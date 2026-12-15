import { createPublicId } from './public-id.util';
import {
  partCountFor,
  PART_SIZE_BYTES,
  PUBLIC_ID_LENGTH,
  titleFromFilename,
} from './video.constants';

describe('video upload helpers', () => {
  it('builds a title from the filename', () => {
    expect(titleFromFilename('folder/my-video.mp4')).toBe('my-video');
    expect(titleFromFilename('.mp4')).toBe('Untitled');
  });

  it('counts multipart parts from the object size', () => {
    expect(partCountFor(1)).toBe(1);
    expect(partCountFor(PART_SIZE_BYTES)).toBe(1);
    expect(partCountFor(PART_SIZE_BYTES + 1)).toBe(2);
  });

  it('creates an 11-character public id', () => {
    const id = createPublicId();
    expect(id).toHaveLength(PUBLIC_ID_LENGTH);
    expect(id).toMatch(/^[0-9A-Za-z]+$/);
  });
});
