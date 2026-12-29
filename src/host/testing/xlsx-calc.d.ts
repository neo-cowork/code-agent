declare module 'xlsx-calc' {
  type IndexFunction = (range: unknown[][], row: number, column?: number) => unknown;
  const calculate: {
    (workbook: import('xlsx').WorkBook): void;
    xlsx_Fx: { INDEX: IndexFunction };
    set_fx(name: string, evaluate: IndexFunction): void;
  };
  export default calculate;
}
