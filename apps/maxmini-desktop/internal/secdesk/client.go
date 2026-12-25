package secdesk

import (
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk"
)

const (
	PipeName    = secdesk.DefaultPipeName
	ServiceName = secdesk.DefaultServiceName
	PipeSDDL    = secdesk.PipeSDDL
)

func Status() secdesk.ServiceStatus {
	return secdesk.QueryServiceStatus()
}

func ValidateSDDL(sddl string) error {
	return secdesk.ValidateStrictPipeSDDL(sddl)
}
