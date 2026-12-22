export const OAUTH_LOOPBACK_REDIRECT = {
  host: '127.0.0.1',
  path: '/callback',
  address(port?: number): string {
    return `http://${this.host}${port === undefined ? '' : `:${port}`}${this.path}`;
  },
} as const;
