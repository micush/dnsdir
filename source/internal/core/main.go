package core

import (
	"fmt"
	"os"
)

func Fatal(err error)           { fmt.Fprintln(os.Stderr, err); os.Exit(1) }
func Fatalf(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...); os.Exit(1) }
