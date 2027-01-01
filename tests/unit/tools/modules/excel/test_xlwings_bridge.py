"""Headless ownership checks for the production live-Excel operations."""

import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

bridge = runpy.run_path(str(Path(__file__).resolve().parents[5] / "scripts/xlwings_bridge.py"))


class WorkbookOwnership(unittest.TestCase):
    def test_no_open_workbook(self):
        xw = SimpleNamespace(books=SimpleNamespace(active=None))
        with patch.dict(sys.modules, {"xlwings": xw}):
            for op in ("read_range", "write_range", "run_macro", "get_active_info", "list_sheets", "create_chart"):
                with self.subTest(operation=op):
                    self.assertEqual(bridge[op](), {
                        "success": False, "code": "EXCEL_NO_OPEN_WORKBOOK",
                        "error": "No workbook is open in Excel",
                    })

    def exercise(self, already_open):
        target = Mock()
        target.name = "sales.xlsm"
        sheet = target.sheets.active
        sheet.name = "Sales"
        other = Mock()
        app = SimpleNamespace(books=[target] if already_open else [])
        xw = SimpleNamespace(apps=[SimpleNamespace(books=[other]), app],
                             Book=Mock(return_value=target), books=SimpleNamespace(active=other))
        path = "reports/sales.xlsm"
        with patch.dict(sys.modules, {"xlwings": xw}):
            write = bridge["write_range"](path, range_addr="B20", data=[[42]])
            self.assertTrue(write["success"], write)
            sheet.range.assert_called_once_with("B20")
            self.assertEqual(sheet.range.return_value.value, [[42]])
            target.save.assert_called_once_with()
            self.assertEqual(target.close.call_count, 0 if already_open else 1)

            macro = bridge["run_macro"](path, "Recalculate", ["Sales"])
            self.assertTrue(macro["success"], macro)
            target.macro.assert_called_once_with("Recalculate")
            target.macro.return_value.assert_called_once_with("Sales")
            target.save.assert_called_once_with()
            self.assertEqual(target.close.call_count, 0 if already_open else 2)
            self.assertEqual([call.args for call in xw.Book.call_args_list], [(path,), (path,)])
            self.assertEqual(other.mock_calls, [])

    def test_user_workbook_stays_open(self):
        self.exercise(True)

    def test_bridge_closes_own_workbook(self):
        self.exercise(False)


if __name__ == "__main__":
    unittest.main()
