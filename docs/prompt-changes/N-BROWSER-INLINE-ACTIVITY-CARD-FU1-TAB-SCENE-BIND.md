# Restored browser records are history

There is no change to model-visible instructions, tool schemas, or prompt content.

The renderer now treats a browser record restored from disk as history, whatever state it stopped in. Its tab label, address and picture come from the saved page. It does not publish a viewport, start a browser link, or count as Neo working in the browser. Input is held while the host has not yet said which browser is running, and while another conversation is using it. When nothing is running, the address bar works and opens a new page for this conversation. Live browser sessions are unchanged.
