export const browserSubmitButtonWordsZh = [
  '提交',
  '发布',
  '发表',
  '发帖',
  '报名',
  '注册',
  '发送',
  '付款',
  '支付',
  '结账',
  '结算',
  '下单',
] as const;

export const browserSubmitFallbackExtraWordsZh = ['确认'] as const;

/**
 * Unambiguous state or read-only prefixes that cannot turn the following verb
 * into a submit/publish action (e.g. 已发布, 未提交, 待付款, 查看提交).
 */
export const browserSubmitNonActionPrefixesZh = [
  '已',
  '未',
  '待',
  '查看',
  '浏览',
  '预览',
] as const;

/**
 * Progress states matched only when they are the entire control label (with
 * optional trailing ellipsis), so action labels like 发布中文版 still match.
 */
export const browserSubmitNonActionWholeLabelsZh = [
  '提交中',
  '发布中',
  '发送中',
  '支付中',
  '付款中',
  '结算中',
] as const;

/**
 * Specific Chinese noun/state phrases that cannot be read as verb + object
 * (e.g. 付款方式, 支付方式, 提交记录, 提交历史, 发布状态, 发布时间).
 */
export const browserSubmitNonActionPhrasesZh = [
  '提交记录',
  '提交历史',
  '发布记录',
  '发布历史',
  '发送记录',
  '发送历史',
  '付款记录',
  '付款历史',
  '支付记录',
  '支付历史',
  '报名记录',
  '报名历史',
  '下单记录',
  '下单历史',
  '付款方式',
  '支付方式',
  '结算方式',
  '发布状态',
  '提交状态',
  '付款状态',
  '支付状态',
  '报名状态',
  '注册状态',
  '发送状态',
  '发布成功',
  '提交成功',
  '报名成功',
  '付款成功',
  '支付成功',
  '发送成功',
  '发送失败',
  '付款失败',
  '支付失败',
  '付款设置',
  '支付设置',
  '支付密码',
  '报名须知',
  '注册协议',
  '注册条款',
  '发布时间',
  '发布日期',
  '发布者',
  '发布人',
  '报名信息',
  '注册信息',
  '付款信息',
  '支付信息',
  '报名表',
] as const;
