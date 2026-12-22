import { connectionFromUrl } from './queue.module';

describe('connectionFromUrl', () => {
  it('parses a local URL', () => {
    expect(connectionFromUrl('redis://localhost:6380')).toEqual({ host: 'localhost', port: 6380, password: undefined, username: undefined, db: 0 });
  });

  it('turns TLS on for rediss:// and decodes credentials', () => {
    expect(connectionFromUrl('rediss://:p%40ss%2Fword@master.tf.cache.amazonaws.com:6379/2')).toEqual({
      host: 'master.tf.cache.amazonaws.com',
      port: 6379,
      password: 'p@ss/word',
      username: undefined,
      db: 2,
      tls: { servername: 'master.tf.cache.amazonaws.com' },
    });
  });
});
