//go:build !windows

package main

import (
	"fmt"
	"os"
)

func processStartMain(string) {
	os.Exit(127)
}

func confineMain([]string) {
	fmt.Fprintln(os.Stderr, "nisyro-sandbox: 此平台的本地沙箱不使用 scopedfs 辅助程序")
	os.Exit(127)
}
