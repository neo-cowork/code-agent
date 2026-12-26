# PDF vision failure: use selectable text

When the configured vision model cannot read a PDF but local extraction succeeds, the read result tells the model that the text below was extracted locally. The note is outside the source text boundary and does not include a provider response or a command. This avoids asking the model to retry extraction with a shell tool and does not change tool selection, the tool schema, or approval behavior.
