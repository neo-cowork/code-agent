// 本地绝对路径三形态：POSIX '/'、Windows 盘符（C:\ 或 C:/）、UNC（\\host\share）。
// openPreview、会话相对链接解析等多处都要认这三种，否则 Windows 绝对路径会被
// 当成相对路径再拼一次工作目录（D:/active/C:/owner/notes.txt 这类坏路径）。
const ABSOLUTE_LOCAL_PATH_RE = /^(?:\/|\\\\|[A-Za-z]:[\\/])/;

export function isAbsoluteLocalPath(filePath: string): boolean {
  return ABSOLUTE_LOCAL_PATH_RE.test(filePath);
}
