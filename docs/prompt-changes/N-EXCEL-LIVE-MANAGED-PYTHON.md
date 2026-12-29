# Live Excel on managed Python

ExcelAutomate and xlwings_execute still require Microsoft Excel for live actions. Their schemas no longer ask users to install bridge dependencies. Neo prepares them on demand. If Excel is unavailable, the model can offer direct file editing or on-screen assistance. The Excel operation parameters and permission checks stay unchanged.

PdfAutomate no longer advertises direct PDF-to-Word conversion: the managed runtime does not ship a converter. The action and its page-range parameters are removed from the tool schema, and the deferred search description and aliases no longer recommend it. PdfAutomate still generates, compresses, reads, merges, and splits PDFs, and extracts tables.
