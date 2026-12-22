package main

import (
	"io"
	"net"
	"os"
	"runtime"
	"strings"
)

func main() {
	if len(os.Args) != 2 || !strings.HasSuffix(strings.TrimSpace(os.Args[1]), "'s password:") || os.Getenv("SSH_ASKPASS_PROMPT") != "" {
		os.Exit(1)
	}
	path := os.Getenv("NISYRO_ASKPASS_PIPE")
	var source io.ReadCloser
	var err error
	if runtime.GOOS == "windows" {
		source, err = os.Open(path)
	} else {
		source, err = net.Dial("unix", path)
	}
	if err != nil {
		os.Exit(1)
	}
	defer source.Close()
	if _, err := io.Copy(os.Stdout, source); err != nil {
		os.Exit(1)
	}
}
