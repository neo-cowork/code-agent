// Cheerio's selector engines still call isTag moved to domhandler in domutils 4.
export * from 'domutils-modern';
export { isTag } from 'domhandler';
