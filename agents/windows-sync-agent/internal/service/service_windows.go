//go:build windows

package service

import (
	"golang.org/x/sys/windows/svc"
)

type Handler struct {
	Run func()
}

func (h *Handler) Execute(args []string, r <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	changes <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	done := make(chan struct{})
	go func() {
		if h.Run != nil {
			h.Run()
		}
		close(done)
	}()
	for {
		select {
		case c := <-r:
			switch c.Cmd {
			case svc.Stop, svc.Shutdown:
				changes <- svc.Status{State: svc.StopPending}
				return false, 0
			}
		case <-done:
			return false, 0
		}
	}
}

func Run(name string, handler *Handler) error {
	return svc.Run(name, handler)
}
