export const enSettingsMcpPersonalAccount = {
  mcpPersonalAccount: {
    setup: 'No key needed. Add and save it, turn on the switch on its card, then sign in with your personal WPS account in the browser.',
    actions: {
      search_files: 'Search files',
      get_file_info: 'View file details',
      read_file: 'Read document',
      'sheet.get_sheets_info': 'View sheets',
      'sheet.get_range_data': 'Read cells',
      'sheet.update_range_data': 'Edit cells',
      'sheet.range_data_batch_update': 'Edit cells',
    } as Record<string, string>,
    otherAction: 'Other action',
    required: 'Kingsoft Docs only works with a personal WPS account, and you signed in with a business account, so the connector is still off. Switch to a personal account in your browser, then sign in again.',
    reconnectRequired: 'Kingsoft Docs only works with a personal WPS account, and you signed in with a business account, so it is not connected. Switch to a personal account in your browser, then sign in again.',
    reconnectIncomplete: 'Sign-in was not completed, so it is not connected. Sign in again to use it.',
  },
};
