// Skill 草稿的可读标题：取描述首分句（与 propose_skill schema 约定一致），
// host 入队时据此生成 displayName，确认卡在缺 displayName 的旧草稿上用同一规则兜底。

/** 标题展示上限（含末尾省略号），超出时英文按词边界截断，CJK 按字截断 */
const MAX_TITLE_CHARS = 40;
const CLAUSE_BREAK_RE = /(?:[。；;！!？?—，,：:]|\.(?=\s|$))/;
const LEADING_CLAUSE_PUNCT_RE = /^[。；;！!？?—，,：:.\s]+/;
const LATIN_WORD_CHAR_RE = /[A-Za-z0-9\u00C0-\u024F'-]/;
const TRAILING_LATIN_WORD_RE = /[A-Za-z0-9\u00C0-\u024F'-]+$/;

/** 拆出描述首分句作标题，其余作副标题；描述为空时 title 为空串。 */
export function splitSkillDraftDescription(
  description: string | undefined,
): { title: string; rest: string; fullDescription: string } {
  const fullDescription = (description ?? '').trim();
  const normalized = fullDescription.replace(LEADING_CLAUSE_PUNCT_RE, '');
  if (!normalized) {
    return { title: '', rest: '', fullDescription: '' };
  }

  const breakMatch = CLAUSE_BREAK_RE.exec(normalized);
  const firstClause = breakMatch ? normalized.slice(0, breakMatch.index).trim() : normalized;

  if (firstClause.length <= MAX_TITLE_CHARS) {
    const rest = breakMatch
      ? normalized.slice(breakMatch.index + breakMatch[0].length).trim()
      : '';
    return { title: firstClause, rest, fullDescription };
  }

  const limit = MAX_TITLE_CHARS - 1;
  const head = firstClause.slice(0, limit);
  let cutLength = limit;
  if (
    LATIN_WORD_CHAR_RE.test(firstClause[limit - 1] ?? '') &&
    LATIN_WORD_CHAR_RE.test(firstClause[limit] ?? '')
  ) {
    const wordStart = head.search(TRAILING_LATIN_WORD_RE);
    if (wordStart > 0 && head.slice(0, wordStart).trim()) {
      cutLength = wordStart;
    }
  }
  const cut = firstClause.slice(0, cutLength).trimEnd();
  const rest = normalized.slice(cut.length).replace(LEADING_CLAUSE_PUNCT_RE, '').trim();
  return { title: `${cut}…`, rest, fullDescription };
}
