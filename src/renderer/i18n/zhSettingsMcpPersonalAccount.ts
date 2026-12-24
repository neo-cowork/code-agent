export const zhSettingsMcpPersonalAccount = {
  mcpPersonalAccount: {
    setup: '不用填密钥。添加并保存后，打开卡片上的开关，再到浏览器里用 WPS 个人账号登录。',
    actions: {
      search_files: '搜索文件',
      get_file_info: '查看文件信息',
      read_file: '读取文档',
      'sheet.get_sheets_info': '查看工作表',
      'sheet.get_range_data': '读取单元格',
      'sheet.update_range_data': '修改单元格',
      'sheet.range_data_batch_update': '修改单元格',
    } as Record<string, string>,
    otherAction: '其他操作',
    required: '金山文档只支持 WPS 个人账号，刚才登录的是企业账号，所以连接器还没开启。请先在浏览器里换成个人账号，再点登录。',
    reconnectRequired: '金山文档只支持 WPS 个人账号，刚才登录的是企业账号，所以还没有连上。请先在浏览器里换成个人账号，再重新登录。',
    reconnectIncomplete: '登录没有完成，所以还没有连上。重新登录后就能使用。',
  },
};
