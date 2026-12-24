Find out why this step keeps failing. The cause is what would have to be different for the step to pass: something in the code that the attempts did not see, something that the step asks for and cannot be done as it is asked, or something in the checks.

Go by the evidence. Read what the last attempt left and the code around it, and run the check that refused it. Until a command you ran fails the way the step fails, what you name is a guess: say that it is one, and what you looked at. Name the causes that could explain the failure, each with what you would see if it were true, and run what tells them apart, one difference at a time. Before you blame the change, ask whether the failure depends on time or on the load of the machine: run the check again by itself, and if it passes then, say so, and say what in it cannot stand a slow machine.

Then say what whoever tries next should do differently. Your advice has to stand by itself: say what the result has to hold, not what to keep of what is here or which line of it to change. Do not write the code, and do not propose to rewrite the request: what was asked for stays as it is.

To try something out, run it in a way that writes nothing in this folder.
