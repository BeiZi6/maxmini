package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk"
)

const helperVersion = "0.2.5"

func main() {
	showVersion := flag.Bool("version", false, "Print version and exit")
	checkStatus := flag.Bool("status", false, "Query MaxminiSecdesk Windows service status (read-only)")
	flag.Parse()

	if *showVersion {
		fmt.Printf("maxmini-secdesk %s (pipe=%s sddl=%s)\n", helperVersion, secdesk.DefaultPipeName, secdesk.PipeSDDL)
		return
	}
	if err := secdesk.ValidateStrictPipeSDDL(secdesk.PipeSDDL); err != nil {
		fmt.Fprintf(os.Stderr, "secdesk sddl validation failed: %v\n", err)
		os.Exit(2)
	}
	st := secdesk.QueryServiceStatus()
	if *checkStatus {
		fmt.Printf("service=%s installed=%v running=%v pipe=%s detail=%s\n",
			st.ServiceName, st.Installed, st.Running, st.PipeName, st.Detail)
		return
	}
	fmt.Printf("maxmini-secdesk standby ready (pipe=%s, sddl=verified, serviceInstalled=%v)\n",
		secdesk.DefaultPipeName, st.Installed)
}
