// 父仓 lint-staged：docs/ 下是归档参考代码（非生产），移动/整理时不应触发 lint。
// 这里用函数形过滤掉 docs/ 路径，其余 ts/tsx 走父仓 eslint --fix。
export default {
  '*.{ts,tsx}': (files) => {
    const filtered = files.filter(
      (f) => !f.includes('/docs/')
    );
    if (filtered.length === 0) return [];
    return [`eslint --fix ${filtered.map((f) => `"${f}"`).join(' ')}`];
  },
};
