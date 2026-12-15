/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await */
import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';

const execFileAsync = promisify(execFile);

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  }, 30000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function registerConfirmAndLogin(email: string) {
    const authService = app.get(AuthService);
    const mailServiceInstance = (authService as any).mailService;
    let capturedToken = '';
    jest
      .spyOn(mailServiceInstance, 'sendConfirmationEmail')
      .mockImplementationOnce(async (_e: string, _n: string, token: string) => {
        capturedToken = token;
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: capturedToken })
      .expect(204);
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'password123' })
      .expect(200);
    return login.body.access_token as string;
  }

  it('uploads directly to storage, processes the video, and streams a byte range', async () => {
    const accessToken = await registerConfirmAndLogin(
      'video-owner@example.com',
    );
    const filePath = join(tmpdir(), `streamtube-${Date.now()}.mp4`);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=160x120:rate=1',
      '-pix_fmt',
      'yuv420p',
      '-t',
      '1',
      filePath,
    ]);
    const bytes = await readFile(filePath);

    const initiated = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        filename: 'clip.mp4',
        contentType: 'video/mp4',
        sizeBytes: bytes.length,
      })
      .expect(201);

    expect(initiated.body.status).toBe('draft');
    expect(initiated.body.publicId).toHaveLength(11);
    expect(initiated.body.parts).toHaveLength(1);

    const upload = await fetch(initiated.body.parts[0].url, {
      method: 'PUT',
      body: bytes,
    });
    expect(upload.ok).toBe(true);
    const etag = upload.headers.get('etag');
    expect(etag).toBeTruthy();

    await request(app.getHttpServer())
      .post(`/videos/${initiated.body.publicId}/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ parts: [{ partNumber: 1, etag }] })
      .expect(202);

    let ready: request.Response | undefined;
    for (let attempt = 0; attempt < 30; attempt++) {
      const current = await request(app.getHttpServer())
        .get(`/videos/${initiated.body.publicId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      if (current.body.status === 'ready' || current.body.status === 'error') {
        ready = current;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    expect(ready?.body.status).toBe('ready');
    expect(ready?.body.durationSeconds).toBeGreaterThan(0);
    expect(ready?.body.thumbnailUrl).toEqual(expect.any(String));

    const playback = await request(app.getHttpServer())
      .get(`/videos/${initiated.body.publicId}/playback`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const ranged = await fetch(playback.body.url, {
      headers: { Range: 'bytes=0-100' },
    });
    expect(ranged.status).toBe(206);
    const partial = Buffer.from(await ranged.arrayBuffer());
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThan(bytes.length);

    const download = await request(app.getHttpServer())
      .get(`/videos/${initiated.body.publicId}/download`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(download.body.url).toContain('response-content-disposition');
  }, 60000);

  it('rejects an upload larger than 10GB before talking to storage', async () => {
    const accessToken = await registerConfirmAndLogin('too-big@example.com');
    const response = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        filename: 'huge.mp4',
        contentType: 'video/mp4',
        sizeBytes: 10 * 1024 * 1024 * 1024 + 1,
      })
      .expect(400);

    expect(response.body.error).toBe('VALIDATION_ERROR');
  });

  it('returns 401 when the caller is anonymous', async () => {
    await request(app.getHttpServer()).get('/videos/abcdefghijk').expect(401);
  });
});
