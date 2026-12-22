-- Setup only. Run on a disposable copy after first-launch setup is complete.
on run argv
    set sourceFile to POSIX file (item 1 of argv)
    set destinationFile to POSIX file (item 2 of argv)
    tell application id "com.apple.Numbers"
        set wb to open sourceFile
        tell wb
            if (count of sheets) is not 2 then error "Unexpected sheet count"
            repeat with expectedName in {"Sales", "Summary"}
                set tab to sheet (contents of expectedName)
                if (count of tables of tab) is not 1 then error "Unexpected table count"
                tell table 1 of tab
                    set name to contents of expectedName
                    if row count < 8 then set row count to 8
                    if column count < 4 then set column count to 4
                end tell
            end repeat
        end tell
        save wb in destinationFile
        close wb saving no
    end tell
end run
