# Excel 示例练习

以下示例沿用原题号。示例题面供训练使用。

## excel-bench-59196

打开 test-59196.xlsx，将 Sheet1 的 H3:H5 依次填写为 D、A、D。
保留工作簿其他区域，将结果另存为 result.xlsx。

## excel-bench-382-29

打开 test-382-29.xlsx。
该文件有 4 个 Sheet：3 个数据表 + 1 个 Totals 表。
需求：将所有数据表的 B2:B26 对应单元格求和，填入 Totals!B2:B26。
例如 Totals!B2 = Sheet1!B2 + Sheet2!B2 + Sheet3!B2。
请用 Python openpyxl 实现，直接修改 test-382-29.xlsx。
预期答案示例：B2=42, B3=36, B4=18

## excel-bench-66-1

打开 test-66-1.xlsx。
Sheet1 中，产品描述末尾包含宽度和高度尺寸（如 "300x800"）。
需求：在 E 列(E2:E11)计算每个产品的面积（平方米 m2），宽x高/1000000。
请用 Python openpyxl 实现，读取描述中的尺寸数字，计算面积并填入 E 列。
预期答案示例：E2=2.4, E3=2, E4=3

## excel-bench-353-50

打开 test-353-50.xlsx。
需求：在 Sheet1 中插入一个新列，对应当前日期的上一个月。
例如如果现在是 2024 年 11 月，则插入 October 列。
同时将前一个月的数据和公式复制到新列中。
请用 Python openpyxl 分析文件结构，然后实现此逻辑。
目标范围：靠近 AL-AO 列。

## excel-bench-91-3

打开 test-91-3.xlsx。
该文件有多个 Sheet，每个 Sheet 的 B 列包含多个词条，C/D 列有金额。
需求：
1. 在 FINAL sheet 中，A 列列出 sheet 名
2. B:H 列的表头基于各 sheet B 列的内容生成
3. 同一 sheet 内重复词条应合并求和
4. I:K 列用现有公式计算
请用 Python openpyxl 实现。
预期表头示例：TRANSFERRING BALANCE, PURCHASE, SALES, CASH PR, CASH DM

## excel-bench-46167

打开 test-46167.xlsx。
A 列是 PRODUCT ID，B 列是 QTY（数量）。
需求：在 D2 单元格创建一个 SUMIF 公式，计算 PRODUCT ID 为 111111 的所有 QTY 之和。
预期结果：D2 = 270（来自 50 + 60 + 70 + 90）。
请直接修改 test-46167.xlsx。

## excel-bench-58994

打开 test-58994.xlsx。
数据格式为 'What:Who-Size-SKU'，例如 'FG:BJ-155-00310'。
需求：提取 Size 部分（如 155），转换为加仑大小（如 '15.5 gals' 或 '750ml'）。
在 Sheet1!F8 单元格输出结果。
请用 Python 或公式实现。
预期答案：F8 = 750ml

## excel-bench-55427

打开 test-55427.xlsx。
该文件有多个 Sheet，包含学校数据。
需求：在 'Compiled and located schools da' Sheet 的 B 列(B2:B1461)，
使用 INDEX/MATCH 从 'URN lookup' Sheet 中查找 DFES number。
匹配逻辑：用 L 列的值在 'URN lookup'!K 列中查找，返回 D 列的值。
预期公式：=INDEX('URN lookup'!$D$2:$D$1461,MATCH(L2,'URN lookup'!$K$2:$K$1461,0))
请用 Python openpyxl 实现。
预期答案示例：B2=2002

## excel-bench-44389

打开 test-44389.xlsx。
数据区域有多列数值，P 列(P2:P7)需要显示每行中大于零的最小值所在的列标题。
如果有多个列的值相同且都是最小值，则用逗号分隔，例如 "KWH,VB"。
请用 Python openpyxl 实现，直接修改 test-44389.xlsx。
预期答案示例：P2=MMX, P3=Catch, P4=KWH,VB, P5=Amazon, P6=KWH
