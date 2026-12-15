import { DataSource } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannel(): Promise<Channel> {
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: `video-${Date.now()}@example.com`,
        password: 'hash',
        is_confirmed: true,
      }),
    );
    return dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'channel',
        nickname: `ch${Date.now().toString(36)}`,
        user_id: user.id,
      }),
    );
  }

  it('persists a draft and rejects a duplicate public id', async () => {
    const channel = await createChannel();
    const repository = dataSource.getRepository(Video);
    const draft = repository.create({
      channel_id: channel.id,
      public_id: 'abc12345678',
      title: 'clip',
      status: 'draft',
      mime_type: 'video/mp4',
      size_bytes: 100,
      upload_id: null,
      original_key: null,
      thumbnail_key: null,
      duration_seconds: null,
      metadata: null,
      error_message: null,
    });
    await repository.save(draft);

    const duplicate = repository.create({
      ...draft,
      id: undefined,
      public_id: 'abc12345678',
    });
    await expect(repository.save(duplicate)).rejects.toMatchObject({
      code: '23505',
    });
  });
});
