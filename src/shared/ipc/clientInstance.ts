/**
 * Per-renderer-instance identity carried on both `/api/events` (query) and
 * `/api/run` (header) so the server can mirror direct-run events to every
 * other connected window without echoing them back to the originator.
 */
export const CLIENT_INSTANCE_ID_HEADER = 'x-neo-client-instance-id';
export const CLIENT_INSTANCE_ID_QUERY = 'clientInstanceId';
