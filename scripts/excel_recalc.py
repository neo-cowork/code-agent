#!/usr/bin/env python3
"""
Excel Formula Validation - 检测 Excel 公式错误
使用 LibreOffice headless 重算，然后 openpyxl 扫描错误
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import shutil

# 7 种 Excel 公式错误
FORMULA_ERRORS = {
    '#REF!', '#DIV/0!', '#VALUE!', '#N/A', '#NAME?', '#NULL!', '#NUM!'
}

# LibreOffice 搜索路径（与 ppt/constants.ts 一致）
LIBREOFFICE_PATHS = [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/usr/bin/libreoffice',
    '/usr/local/bin/libreoffice',
]


MAX_FORMULA_VALUES = 50
MAX_ROW_LABEL_CHARS = 40


def find_libreoffice():
    """查找 LibreOffice 可执行文件"""
    # 环境变量优先
    env_path = os.environ.get('LIBREOFFICE_PATH')
    if env_path and os.path.isfile(env_path):
        return env_path

    for p in LIBREOFFICE_PATHS:
        if os.path.isfile(p):
            return p

    for candidate in ('soffice', 'libreoffice'):
        found = shutil.which(candidate)
        if found and os.path.isfile(found):
            return found

    return None


def recalc_with_libreoffice(input_path, lo_path):
    """用 LibreOffice headless 重算公式"""
    tmpdir = tempfile.mkdtemp()
    in_dir = os.path.join(tmpdir, 'in')
    out_dir = os.path.join(tmpdir, 'out')
    os.makedirs(in_dir, exist_ok=True)
    os.makedirs(out_dir, exist_ok=True)
    try:
        # 复制源文件到隔离输入目录，避免同目录覆盖问题
        base_name = os.path.basename(input_path)
        tmp_input = os.path.join(in_dir, base_name)
        shutil.copy2(input_path, tmp_input)

        # LibreOffice headless 重算
        cmd = [
            lo_path,
            '--headless',
            '--convert-to', 'xlsx',
            '--outdir', out_dir,
            tmp_input
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)

        # 返回重算后的文件路径
        stem, _ = os.path.splitext(base_name)
        output_path = os.path.join(out_dir, f'{stem}.xlsx')
        if proc.returncode == 0 and os.path.exists(output_path):
            return output_path, tmpdir, None
        stderr = (proc.stderr or proc.stdout or '').strip()
        reason = f'LibreOffice exited with code {proc.returncode}' + (f': {stderr[:200]}' if stderr else '')
        return None, tmpdir, reason
    except Exception as exc:
        return None, tmpdir, f'LibreOffice recalculation failed: {exc}'


def serialize_cell_value(val):
    if hasattr(val, 'isoformat'):
        return val.isoformat()
    if isinstance(val, (int, float, str, bool)) or val is None:
        return val
    return str(val)


def row_label(row, coordinate):
    """公式左侧第一个文字单元格（如 A3 的“华北”）：把计算值和它说的那一行对上，不用猜行序。"""
    for cell in row:
        if cell.coordinate == coordinate:
            return None
        if isinstance(cell.value, str) and cell.value.strip() and not cell.value.startswith('='):
            return cell.value.strip()[:MAX_ROW_LABEL_CHARS]
    return None


def scan_formulas(file_path, max_values=MAX_FORMULA_VALUES):
    """扫描 Excel 文件中的公式、计算值与错误"""
    try:
        import openpyxl
    except ImportError:
        return {
            'success': False,
            'error': '需要安装 openpyxl: pip install openpyxl'
        }

    wb = openpyxl.load_workbook(file_path, data_only=True)
    wb_formulas = openpyxl.load_workbook(file_path, data_only=False)

    total_formulas = 0
    total_errors = 0
    error_summary = []
    formula_values = []
    omitted_formula_values = 0

    for sheet_name in wb.sheetnames:
        ws_data = wb[sheet_name]
        ws_formula = wb_formulas[sheet_name]

        for row in ws_formula.iter_rows():
            for cell in row:
                # 检查是否是公式
                if cell.value and isinstance(cell.value, str) and cell.value.startswith('='):
                    total_formulas += 1

                    # 检查对应的计算值是否是错误
                    data_cell = ws_data[cell.coordinate]
                    val = data_cell.value

                    if len(formula_values) < max_values:
                        formula_values.append({
                            'sheet': sheet_name,
                            'cell': cell.coordinate,
                            'formula': str(cell.value),
                            'value': serialize_cell_value(val),
                            'row_label': row_label(row, cell.coordinate),
                        })
                    else:
                        omitted_formula_values += 1

                    # openpyxl 中公式错误通常以字符串形式存在
                    if val is not None and str(val) in FORMULA_ERRORS:
                        total_errors += 1
                        error_summary.append({
                            'cell': cell.coordinate,
                            'sheet': sheet_name,
                            'error_type': str(val),
                            'formula': str(cell.value),
                        })

    wb.close()
    wb_formulas.close()

    return {
        'success': True,
        'total_formulas': total_formulas,
        'total_errors': total_errors,
        'error_summary': error_summary,
        'formula_values': formula_values,
        'omitted_formula_values': omitted_formula_values,
        'status': 'clean' if total_errors == 0 else 'errors_found',
    }


def main():
    parser = argparse.ArgumentParser(description='Excel Formula Validation')
    parser.add_argument('--file', required=True, help='Excel file path')
    parser.add_argument('--recalc', action='store_true', help='Recalculate with LibreOffice first')
    parser.add_argument('--max-values', type=int, default=MAX_FORMULA_VALUES, help='Maximum formula values to return')
    args = parser.parse_args()

    if not os.path.exists(args.file):
        print(json.dumps({'success': False, 'error': f'文件不存在: {args.file}'}))
        sys.exit(1)

    scan_path = args.file
    tmpdir = None
    recalc_requested = bool(args.recalc)
    recalculated = False
    recalc_skipped_reason = None

    # 可选：先用 LibreOffice 重算
    if recalc_requested:
        lo_path = find_libreoffice()
        if lo_path:
            recalced, tmpdir, recalc_error = recalc_with_libreoffice(args.file, lo_path)
            if recalced:
                scan_path = recalced
                recalculated = True
            else:
                recalc_skipped_reason = recalc_error or 'LibreOffice recalculation failed; formulas were not recalculated'
        else:
            recalc_skipped_reason = 'LibreOffice (soffice) was not found; formulas were not recalculated'

    result = scan_formulas(scan_path, max_values=max(0, args.max_values))

    if result.get('success'):
        result['recalc_requested'] = recalc_requested
        result['recalculated'] = recalculated
        if recalc_skipped_reason:
            result['recalc_skipped_reason'] = recalc_skipped_reason
        if recalc_requested and not recalculated and result.get('total_errors', 0) == 0:
            result['status'] = 'not_recalculated'

    # 清理临时目录
    if tmpdir and os.path.exists(tmpdir):
        shutil.rmtree(tmpdir, ignore_errors=True)

    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
