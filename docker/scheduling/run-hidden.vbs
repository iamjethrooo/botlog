' Use the GUI script host so scheduled Node jobs never open a console or take focus.
' Wait and propagate Node's exit code so Task Scheduler still tracks the real job.
Option Explicit
Dim arguments, command, index, shell
Set arguments = WScript.Arguments
If arguments.Count < 2 Then WScript.Quit 2
command = ""
For index = 0 To arguments.Count - 1
    If InStr(arguments(index), Chr(34)) > 0 Then WScript.Quit 2
    If index > 0 Then command = command & " "
    command = command & Chr(34) & arguments(index) & Chr(34)
Next
Set shell = CreateObject("WScript.Shell")
WScript.Quit shell.Run(command, 0, True)
