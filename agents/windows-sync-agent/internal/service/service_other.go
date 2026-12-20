//go:build !windows

package service

type Handler struct {
	Run func()
}

func Run(name string, handler *Handler) error {
	if handler != nil && handler.Run != nil {
		handler.Run()
	}
	return nil
}
