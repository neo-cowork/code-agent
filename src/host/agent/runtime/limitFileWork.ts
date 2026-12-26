// Only describe requested operations. A task description supplies names,
// never evidence of what exists on disk. Accept plain basenames only.
export function pendingFileWork(request: string, language: 'zh' | 'en' | 'fr' | 'ja'): string | undefined {
  const read = /^(?:请)?读取\s*([\p{L}\p{N}_.-]+\.\w+)(?=[，,。\s])/u.exec(request.trim());
  const write = /写入\s*([\p{L}\p{N}_.-]+\.\w+)(?=[。\s，,]|$)/u.exec(request);
  if (!read || !write) return;
  const source = read[1];
  const target = write[1];
  switch (language) {
    case 'zh': return `本次还没有读取「${source}」，也没有写入「${target}」。`;
    case 'en': return `I haven't read “${source}” or written to “${target}” in this run.`;
    case 'fr': return `Je n’ai pas encore lu « ${source} » ni écrit dans « ${target} » lors de cette tentative.`;
    case 'ja': return `今回は「${source}」の読み取りも「${target}」への書き込みもまだ行っていません。`;
  }
}

// Limit this check to affirmative file-state assertions in prose. Preserve
// quoted examples, code and filenames that happen to contain these words.
export function assertsFileState(content: string): boolean {
  const prose = content.replace(/^\s*>.*$|```[\s\S]*?```|`[^`\n]*`|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm,
    quoted => /\.[a-z0-9]+[」”"`]$/i.test(quoted) ? '.file' : ' ');
  return [
    /(?:ファイル|両方|どちらも|\.\w+)[^。\n]*(?:作られていな|未作成(?![.\w])|作成されていな|存在し(?:な|ません)|見つかりません|(?:中身|内容)?[はが]空(?:です|で|[。・、]|$))/,
    /(?:文件|文档|\.\w+)[^。\n]*(?:不存在|尚未创建|未创建|为空|是空的|没有创建)/,
    /(?:\bfiles?|\.\w+)\s+(?:(?:is|are) (?:missing|empty)|(?:does|do) not exist|(?:has|have) not been created)/i,
    /(?:\bfichiers?|\.\w+)\s+(?:n[’']existe(?:nt)? pas|(?:est|sont) vides?|n[’'](?:a|ont) pas été créé)/i,
  ].some(pattern => pattern.test(prose));
}
