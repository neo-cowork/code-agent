// A task without a list may have been asked a question only: 季度销售.xlsx里哪个区域卖得最好. It then owes no file.
// So the wish for a file has to be written out here, and words we do not know are none.
import { NEAR } from './gluedFileNames';

/** Stands for every file name, so that words inside a name do not count: 汇总.xlsx, 更新记录.xlsx. */
const FILE = '@';
const REST = '[^，,。；;！!？?\\n@]';
const OTHER_NAME_RE = /[^\s，,。；;：:！!？?“”"「」『』《》@]{1,300}?\.[A-Za-z]{2,5}(?!\w)/gu;
const NOT = "(?:不要(?!的)|不用|不必|不需要|无需|禁止|请勿|切勿|(?<![特区分级类性])别(?![忘的人])|\\b(?:do\\s+not|don['’]t|never|without|no\\s+need\\s+to)\\b(?!\\s+forget))";
const NOT_WANTED_RE = new RegExp(`${NOT}(?:(?!\\.\\s)${REST}|${FILE})*`, 'giu');
/** 不要生成 in front of a name. In 不要改动原表另存为X the file is wanted. */
const NOT_SAVED_END_RE = new RegExp(`${NOT}\\s*(?:再|去)?(?:另存|保存|存|写|生成|制作|创建|新建|导出|输出|做|出|(?:sav|writ|creat|mak|produc|generat|export)\\w*)${REST}*$`, 'iu');
const FILE_KIND = '(?:表格?|文件|文档|文稿|报告|报表|图表?|工作簿|幻灯片|演示稿|网页|副本|PPT|PDF|Word|Excel|CSV)';
/** 出一份表格, 弄个图, 转成PDF, 出一份华东X. 有一份X, 这个文件, 哪张表 tell or ask about one that is there. */
const NEW_FILE_RE = new RegExp(`(?:(?<![这那哪每有是了过第某同])一[份个张]|(?<![这那哪每有是了过某一二两三四五六七八九十几多各整\\d])(?:份|个(?![人别体]))|[来画弄搞出做给我发]张)${REST}{0,12}?(?:${FILE_KIND}|${FILE})|[做出来搞弄建]一[份张](?=\\s*(?:$|[，,。；;！!\\n]))|(?:(?<!完)成|(?<![因认作])为)(?!${REST}{0,3}[这那该])${REST}{0,8}${FILE_KIND}|\\b(?:give|send|hand|get|want|need|like|into|as)\\b[^.;!?]{0,40}\\ban?\\s+(?:[\\w-]+\\s+){0,3}(?:file|spreadsheet|workbook|pdf|document|copy|deck|presentation|version)\\b`, 'iu');
/** 数据放在X里, 明细都保存在X: tells where the numbers are. 把数据放在X does not. */
const KEPT_IN_RE = new RegExp(`(?<![把将]${REST}{0,20})(?:数据|内容|明细|信息|资料)${REST}{0,8}?在${REST}{0,6}${FILE}`, 'gu');
/** 汇总到华东X, 把合计输入X, 结果放X, "added to X", and 把 … 到X whatever the verb is. 输入文件X tells where the numbers are. */
const INTO_FILE_RE = new RegExp(`(?:(?:汇总|整理|合并|写|存|填|加|补|插|录|复制|粘贴|导出|输出|同步)${REST}{0,6}?[到进入至成为]|放[到在进入]?|[把将](?:${REST}|${FILE}){1,40}?(?:[到进入至]|放在?)|输入(?!文件|是|为|[:：])|[弄搞](?![清懂明])|(?:结果|文件名)(?!在)|→|[-=]>)(?:(?!的)${REST}){0,10}${FILE}|\\binto\\s+(?:the\\s+)?${FILE}|\\b(?:add|append|sav|writ|export|put|cop)\\w*\\b[^.;!?@]{0,40}\\bto\\s+(?:the\\s+)?${FILE}|${FILE}\\s+(?:needs|should|must)\\b`, 'iu');
/** 导出的, 更新过, 修改时间: about something that was done before. */
const DONE_BEFORE = '(?!(?:出来|完|好|过|后|了)*的|过|于|时间|日期|频率|记录|情况)';
const ACTION = `(?:另存|保存|(?<!库)存(?=[为成到进入下])|写(?=[到进入成])|导出|输出|生成|制作|创建|新建|新增|(?<![权体比])重新?[做写建弄搞来出]|备份|复制|画(?=[出图])|刷新|更新|修改|编辑|覆盖|替换|改(?![进善革观])|[添追]加|加(?=[一两几个上入进到])(?!一起)|加(?![盟权班工]|拿大)(?=(?:(?!的)${REST}){0,6}(?:行|列|公式|合计|总计|小计|备注|注释|标题|表头|颜色|底色|边框))|删|(?<!过)去[掉除重]|剔除|清空|补[上齐全充]|填[到进入上充写]|插入|排序|调整|(?<![目指])标[注记红黄]|高亮|冻结|隐藏|命名)${DONE_BEFORE}`;
/** Also 要更新的文件：X, 需要的文件：X. */
const ACTION_RE = new RegExp(`${ACTION}(?!了)|要(?:更新|修改|编辑|改动?|生成|导出|输出|交付|保存)?的(?:文件|表格?)[是为:：]`, 'u');
/** 把X按金额排序, 给X加一行: a change even next to a question. 刚把X更新好 is over. */
const ACTION_ON_FILE_RE = new RegExp(`(?:(?<!刚|已经|昨天|上次|之前)[把将]|给${FILE}).{0,200}?${ACTION}`, 'u');
const QUESTION_RE = /哪|什么|多少|是否|是不是|有没有|有无|怎么|怎样|如何|为何|谁|(?:刚|已经|昨天|上次|之前)[把将]/u;
const CLAUSE_END_RE = /[，,。；;！!？?\n]|\.(?:\s|$)|然后|并且?|再|接着|告诉我/u;
/** "Add a total row", "and save it". "Which product sold best", "how did sales change" ask for nothing to be done. */
const ENGLISH_ACTION_RE = /(?:^|[.,;:!?\n]|\b(?:and|then|please|also|you|just|now|but|or)\b|\b(?:you|want|need|like|remember|forget)\s+to\b)\s*(?:save|write|create|make(?!\s+(?:sense|sure))|produce|generate|re(?:generate|create|build|write|do|fresh|name|move|place)|export|build|draw|plot|prepare|turn|convert|put|store|output|deliver|copy|move|merge|paste|enter|(?:update|fill|correct)(?!\s+(?:me|us)\b)|add(?!\s+up\b)|edit|modify|change|append|insert|delete|overwrite|fix|extend|sort|format|highlight|clean)\b/iu;

/**
 * The request asks to save, create or change a file. A name counts as a file that is there when it ends with one,
 * because Chinese wording can stand right in front of it: 瞅瞅季度销售.xlsx.
 */
export function asksForFile(request: string, names: readonly string[], isThere: (file: string) => boolean): boolean {
  const endThatIsThere = (name: string): string | undefined => {
    const last = name.includes('/') ? name.indexOf('/') : name.length - 1;
    // a.csv is no part of data.csv.
    const start = Array.from({ length: last + 1 }, (_, at) => at).slice(-NEAR).find((at) => (at === 0 || !/^[\w-]{2}/.test(name.slice(at - 1))) && isThere(name.slice(at)));
    return start === undefined ? undefined : name.slice(start);
  };
  let text = request;
  const missing: string[] = [];
  const read = (found: readonly string[]) => found.forEach((name) => {
    const file = endThatIsThere(name);
    if (file) text = text.replaceAll(file, FILE);
    else missing.push(name);
  });
  read([...names].sort((a, b) => b.length - a.length));
  // The parser knows no .csv or .md.
  read((text.match(OTHER_NAME_RE) ?? []).filter((name) => !missing.includes(name)));
  if (missing.some((name) => !NOT_SAVED_END_RE.test(text.slice(0, text.indexOf(name) + name.length)))) return true;
  text = text.replace(NOT_WANTED_RE, ' ').replace(KEPT_IN_RE, FILE);
  return NEW_FILE_RE.test(text) || INTO_FILE_RE.test(text) || ENGLISH_ACTION_RE.test(text)
    || text.split(CLAUSE_END_RE).some((clause) => ACTION_ON_FILE_RE.test(clause) || (ACTION_RE.test(clause) && !QUESTION_RE.test(clause)));
}
