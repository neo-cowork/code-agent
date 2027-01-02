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
  '购买',
  '抢购',
  '订购',
  '确认订单',
  '确认收货',
  '重发',
] as const;

export const browserSubmitFallbackExtraWordsZh = ['确认'] as const;

/**
 * State or read-only words that, directly before an action word, turn it into
 * a state or an object (已发布, 未提交, 待付款, 查看提交).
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
 * Endings that only look like one of the prefixes above: setting a state is
 * the action itself (设为已发布, 标记已付款), and 接待 / 招待 are other words.
 */
export const browserSubmitNonActionPrefixExceptionsZh = [
  '为已',
  '成已',
  '确认已',
  '标记已',
  '接待',
  '招待',
] as const;

/**
 * Nouns and results in which the action word is only a modifier. They count
 * when they end the label: 付款方式 stays a noun, 发布人事通知 is not 发布人.
 */
export const browserSubmitNounLabelsZh = [
  '付款方式',
  '支付方式',
  '结算方式',
  '支付密码',
  '报名须知',
  '注册协议',
  '注册条款',
  '付款记录',
  '付款历史',
  '支付记录',
  '支付历史',
  '报名记录',
  '报名历史',
  '下单记录',
  '下单历史',
  '购买记录',
  '购买历史',
  '购买状态',
  '购买成功',
  '购买方式',
  '购买须知',
  '购买协议',
  '购买详情',
  '订购记录',
  '订购历史',
  '订购状态',
  '订购成功',
  '重发记录',
  '重发状态',
  '重发成功',
  '付款状态',
  '支付状态',
  '报名状态',
  '注册状态',
  '发布成功',
  '提交成功',
  '报名成功',
  '付款成功',
  '支付成功',
  '发送成功',
  '发布者',
  '发布人',
  '报名表',
] as const;

/** Endings that keep one of the nouns above a noun (支付方式管理, 付款记录查询). */
export const browserSubmitNounLabelTailsZh = [
  '管理',
  '设置',
  '说明',
  '详情',
  '查询',
  '列表',
] as const;

/** Progress states, only as the entire label (optional ellipsis), so 发布中文版 still counts as an action. */
export const browserSubmitProgressLabelsZh = [
  '提交中',
  '发布中',
  '发送中',
  '支付中',
  '付款中',
  '结算中',
  '购买中',
  '订购中',
  '重发中',
] as const;

/**
 * Labels that read as a noun or a state on their own, but as verb + object as
 * soon as other words join them (提交状态报告, 批量提交记录, 发送失败通知).
 * They count only as the whole label, optionally after one of the leads below.
 */
export const browserSubmitWholeLabelsZh = [
  '提交记录',
  '提交历史',
  '提交状态',
  '发布记录',
  '发布历史',
  '发送记录',
  '发送历史',
  '发送状态',
  '发送失败',
  '付款失败',
  '支付失败',
  '购买失败',
  '订购失败',
  '重发失败',
] as const;

export const browserSubmitWholeLabelLeadsZh = [
  '查看',
  '查看全部',
  '查看所有',
  '浏览',
  '预览',
  '查询',
  '搜索',
  '筛选',
  '导出',
  '下载',
  '我的',
  '历史',
  '最近',
] as const;
