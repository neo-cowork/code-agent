export const ITEM_VERSION_DIRECTORY = 'item-versions';
export const ITEM_COPY_MAX_BYTES = 16 * 1024 * 1024;
/** What one background run may keep in memory of the files it wrote, until it settles. */
export const ITEM_HELD_MAX_BYTES = 4 * ITEM_COPY_MAX_BYTES;
