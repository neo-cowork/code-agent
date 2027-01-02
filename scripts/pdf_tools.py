#!/usr/bin/env python3
"""
PDF Tools - PDF 合并/拆分/表格提取
"""

import argparse
import json
import os
import sys


def _exception_failure(exc):
    # Preserve localized library details and filenames in an ASCII diagnostic.
    detail = str(exc).encode('ascii', 'backslashreplace').decode()
    return {'success': False, 'error': f'{type(exc).__name__}: {detail}'}


def _missing_pdf(path):
    return {'success': False, 'code': 'PDF_INPUT_NOT_FOUND', 'error': f'PDF not found: {path!a}'}


def merge_pdfs(params):
    """合并多个 PDF"""
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return {
            'success': False,
            'error': 'pypdfium2 is not available in the built-in Python runtime. Reinstall the Python runtime and try again.',
        }

    input_files = params.get('input_files', [])
    output_path = params.get('output_path')

    if not input_files or len(input_files) < 2:
        return {'success': False, 'error': 'At least two input files are required'}
    if not output_path:
        return {'success': False, 'error': 'output_path is required'}

    for f in input_files:
        if not os.path.exists(f):
            return _missing_pdf(f)

    merged = None
    try:
        merged = pdfium.PdfDocument.new()
        for f in input_files:
            src = pdfium.PdfDocument(f)
            try:
                merged.import_pages(src)
            finally:
                src.close()
        merged.save(output_path)
    except Exception as e:
        return _exception_failure(e)
    finally:
        if merged is not None:
            merged.close()

    try:
        size = os.path.getsize(output_path)
    except Exception as e:
        return _exception_failure(e)
    return {
        'success': True,
        'output_path': output_path,
        'input_count': len(input_files),
        'file_size': size,
    }


def split_pdf(params):
    """按页码范围拆分 PDF"""
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return {
            'success': False,
            'error': 'pypdfium2 is not available in the built-in Python runtime. Reinstall the Python runtime and try again.',
        }

    input_path = params.get('input_path')
    ranges = params.get('ranges', [])  # e.g. [{"start": 0, "end": 3, "output": "part1.pdf"}]

    if not input_path or not os.path.exists(input_path):
        return _missing_pdf(input_path)
    if not ranges:
        return {'success': False, 'error': 'ranges is required'}

    src = None
    try:
        with open(input_path, 'rb') as f:
            src_bytes = f.read()
        src = pdfium.PdfDocument(src_bytes)
        total_pages = len(src)
        outputs = []

        for r in ranges:
            start = r.get('start', 0)
            end = r.get('end', total_pages)
            output = r.get('output')

            if not output:
                return {'success': False, 'error': 'Each range requires an output'}
            if start < 0 or end > total_pages or start >= end:
                return {'success': False, 'code': 'PDF_PAGE_RANGE_INVALID', 'error': f'Invalid page range: {start}-{end} (total pages: {total_pages})'}

            writer = pdfium.PdfDocument.new()
            try:
                writer.import_pages(src, pages=list(range(start, end)))
                writer.save(output)
            finally:
                writer.close()

            outputs.append({
                'output_path': output,
                'pages': f'{start + 1}-{end}',
                'page_count': end - start,
                'file_size': os.path.getsize(output),
            })

        return {
            'success': True,
            'total_pages': total_pages,
            'outputs': outputs,
        }
    except Exception as e:
        return _exception_failure(e)
    finally:
        if src is not None:
            src.close()


def extract_tables(params):
    """从 PDF 中提取表格"""
    try:
        import pdfplumber
    except ImportError:
        return {
            'success': False,
            'error': 'pdfplumber is not available in the built-in Python runtime. Reinstall the Python runtime and try again.',
        }

    input_path = params.get('input_path')
    pages = params.get('pages')  # optional: list of page numbers (0-indexed)

    if not input_path or not os.path.exists(input_path):
        return _missing_pdf(input_path)

    try:
        all_tables = []
        with pdfplumber.open(input_path) as pdf:
            target_pages = pages if pages else range(len(pdf.pages))

            for page_idx in target_pages:
                if page_idx >= len(pdf.pages):
                    continue
                page = pdf.pages[page_idx]
                tables = page.extract_tables()
                for table_idx, table in enumerate(tables):
                    all_tables.append({
                        'page': page_idx + 1,
                        'table_index': table_idx,
                        'rows': len(table),
                        'columns': len(table[0]) if table else 0,
                        'data': table,
                    })

        return {
            'success': True,
            'total_tables': len(all_tables),
            'tables': all_tables,
        }
    except Exception as e:
        return _exception_failure(e)


def main():
    parser = argparse.ArgumentParser(description='PDF Tools')
    parser.add_argument('--operation', required=True,
                        choices=['merge', 'split', 'extract_tables'],
                        help='Operation to perform')
    parser.add_argument('--params', required=True, help='JSON parameters')
    args = parser.parse_args()

    try:
        params = json.loads(args.params)
    except json.JSONDecodeError as e:
        print(json.dumps({'success': False, 'error': f'Invalid JSON: {e!a}'}))
        sys.exit(1)

    operations = {
        'merge': merge_pdfs,
        'split': split_pdf,
        'extract_tables': extract_tables,
    }

    result = operations[args.operation](params)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
