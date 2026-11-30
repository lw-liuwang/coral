//go:build windows

package desktop

import (
	"errors"
	"fmt"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type instance struct {
	mutex windows.Handle
	open  windows.Handle
	quit  windows.Handle
}

// All named objects allow only the current SID. No PID, URL or control secret is
// read from an editable file, and the only remote actions are open and quit.
func instanceNames(config string) (string, *windows.SecurityAttributes, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", nil, err
	}
	sid := user.User.Sid.String()
	key, err := profileKey(config, sid)
	if err != nil {
		return "", nil, err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;GA;;;" + sid + ")")
	if err != nil {
		return "", nil, err
	}
	return `Local\Coral.` + key, &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}, nil
}

func acquireInstance(config string) (*instance, bool, error) {
	name, attrs, err := instanceNames(config)
	if err != nil {
		return nil, false, err
	}
	mutex, err := windows.CreateMutex(attrs, true, windows.StringToUTF16Ptr(name))
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		windows.CloseHandle(mutex)
		if err := signalInstance(config, false); err != nil {
			return nil, false, err
		}
		return nil, true, nil
	}
	if err != nil {
		return nil, false, err
	}
	i := &instance{mutex: mutex}
	i.open, err = windows.CreateEvent(attrs, 0, 0, windows.StringToUTF16Ptr(name+".Open"))
	if err == nil {
		i.quit, err = windows.CreateEvent(attrs, 0, 0, windows.StringToUTF16Ptr(name+".Quit"))
	}
	runtime.KeepAlive(attrs)
	if err != nil {
		i.close()
		return nil, false, err
	}
	return i, false, nil
}

func signalInstance(config string, quit bool) error {
	name, _, err := instanceNames(config)
	if err != nil {
		return err
	}
	suffix := ".Open"
	if quit {
		suffix = ".Quit"
	}
	deadline := time.Now().Add(8 * time.Second)
	for {
		event, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, windows.StringToUTF16Ptr(name+suffix))
		if err == nil {
			err = windows.SetEvent(event)
			windows.CloseHandle(event)
			if err != nil || !quit {
				return err
			}
			mutex, err := windows.OpenMutex(windows.SYNCHRONIZE|windows.MUTEX_MODIFY_STATE, false, windows.StringToUTF16Ptr(name))
			if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
				return nil
			}
			if err != nil {
				return err
			}
			defer windows.CloseHandle(mutex)
			state, err := windows.WaitForSingleObject(mutex, 10000)
			if err != nil {
				return err
			}
			if state == windows.WAIT_OBJECT_0 || state == windows.WAIT_ABANDONED {
				windows.ReleaseMutex(mutex)
				return nil
			}
			return errors.New("Coral 尚未退出，请稍后重试；安装程序不会强制结束进程")
		}
		if !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
			return err
		}
		// No mutex means the application is already stopped. An existing mutex
		// may belong to an instance that is still publishing its control events.
		mutex, check := windows.OpenMutex(windows.SYNCHRONIZE, false, windows.StringToUTF16Ptr(name))
		if errors.Is(check, windows.ERROR_FILE_NOT_FOUND) {
			if quit {
				return nil
			}
			return errors.New("Coral 启动已结束，请重新打开")
		}
		if check != nil {
			return check
		}
		windows.CloseHandle(mutex)
		if time.Now().After(deadline) {
			return fmt.Errorf("Coral 正在启动，请稍后重试：%w", err)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func (i *instance) close() {
	if i.open != 0 {
		windows.CloseHandle(i.open)
	}
	if i.quit != 0 {
		windows.CloseHandle(i.quit)
	}
	if i.mutex != 0 {
		windows.ReleaseMutex(i.mutex)
		windows.CloseHandle(i.mutex)
	}
}
