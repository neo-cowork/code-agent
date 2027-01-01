# Excel and PDF failure diagnostics

The model receives English process diagnostics with the failing script and cause.
Missing components now return a failed result. The scripts distinguish EXCEL_NO_OPEN_WORKBOOK,
PDF_INPUT_NOT_FOUND and PDF_PAGE_RANGE_INVALID so the host can give localized recovery
guidance. Non-ASCII path and exception details are escaped in script diagnostics.
Managed runtime codes, tool inputs, permission checks and successful outputs are unchanged.
