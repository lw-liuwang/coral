//go:build windows

package desktop

import (
	"context"
	_ "embed"
	"fmt"
	"log"
	"syscall"
	"unsafe"

	appruntime "coral/internal/runtime"
	"golang.org/x/sys/windows"
)

var (
	user32                 = windows.NewLazySystemDLL("user32.dll")
	shell32                = windows.NewLazySystemDLL("shell32.dll")
	registerClass          = user32.NewProc("RegisterClassExW")
	createWindow           = user32.NewProc("CreateWindowExW")
	defWindowProc          = user32.NewProc("DefWindowProcW")
	getMessage             = user32.NewProc("GetMessageW")
	translateMessage       = user32.NewProc("TranslateMessage")
	dispatchMessage        = user32.NewProc("DispatchMessageW")
	destroyWindow          = user32.NewProc("DestroyWindow")
	postQuitMessage        = user32.NewProc("PostQuitMessage")
	postMessage            = user32.NewProc("PostMessageW")
	setTimer               = user32.NewProc("SetTimer")
	loadIcon               = user32.NewProc("LoadIconW")
	messageBox             = user32.NewProc("MessageBoxW")
	createPopupMenu        = user32.NewProc("CreatePopupMenu")
	appendMenu             = user32.NewProc("AppendMenuW")
	destroyMenu            = user32.NewProc("DestroyMenu")
	trackPopupMenu         = user32.NewProc("TrackPopupMenu")
	setForegroundWindow    = user32.NewProc("SetForegroundWindow")
	getCursorPos           = user32.NewProc("GetCursorPos")
	notifyIcon             = shell32.NewProc("Shell_NotifyIconW")
	registerWindowMessage  = user32.NewProc("RegisterWindowMessageW")
	createIconFromResource = user32.NewProc("CreateIconFromResourceEx")
	destroyIcon            = user32.NewProc("DestroyIcon")
)

//go:embed coral.ico
var coralIcon []byte

const (
	wmClose           = 0x0010
	wmDestroy         = 0x0002
	wmTimer           = 0x0113
	wmQueryEndSession = 0x0011
	wmEndSession      = 0x0016
	wmTray            = 0x8001
	wmServerStopped   = 0x8002
	wmOpenBrowser     = 0x8003
)

type windowClass struct {
	Size, Style                        uint32
	Proc                               uintptr
	ClassExtra, WindowExtra            int32
	Instance, Icon, Cursor, Background windows.Handle
	MenuName, ClassName                *uint16
	SmallIcon                          windows.Handle
}
type point struct{ X, Y int32 }
type message struct {
	Window         windows.Handle
	Message        uint32
	WParam, LParam uintptr
	Time           uint32
	Point          point
	Private        uint32
}
type iconData struct {
	Size                uint32
	Window              windows.Handle
	ID, Flags, Callback uint32
	Icon                windows.Handle
	Tip                 [128]uint16
	State, StateMask    uint32
	Info                [256]uint16
	Version             uint32
	InfoTitle           [64]uint16
	InfoFlags           uint32
	GUID                windows.GUID
	BalloonIcon         windows.Handle
}
type tray struct {
	window                windows.Handle
	icon                  iconData
	instance              *instance
	url, dataDir, logFile string
	cancel                context.CancelFunc
	stopping              bool
	result                chan error
	taskbarCreated        uint32
}

var currentTray *tray
var windowCallback = syscall.NewCallback(trayWindowProc)

func showError(title, text string) {
	messageBox.Call(0, uintptr(unsafe.Pointer(windows.StringToUTF16Ptr(text))), uintptr(unsafe.Pointer(windows.StringToUTF16Ptr(title))), 0x10)
}

func showDiagnosticError(text, logFile string) {
	result, _, _ := messageBox.Call(0, uintptr(unsafe.Pointer(windows.StringToUTF16Ptr(text+"\n\n是否打开日志文件？"))), uintptr(unsafe.Pointer(windows.StringToUTF16Ptr("无法启动 Coral"))), 0x14)
	if result == 6 {
		if err := openPath(logFile); err != nil {
			showError("无法打开日志", logFile+"\n\n"+err.Error())
		}
	}
}

func openPath(target string) error {
	return windows.ShellExecute(0, windows.StringToUTF16Ptr("open"), windows.StringToUTF16Ptr(target), nil, nil, windows.SW_SHOWNORMAL)
}

func runTray(instance *instance, server *appruntime.Server, ctx context.Context, cancel context.CancelFunc, dataDir, logFile string, open bool) error {
	var module windows.Handle
	if err := windows.GetModuleHandleEx(0, nil, &module); err != nil {
		return err
	}
	className := windows.StringToUTF16Ptr("CoralDesktopWindow")
	icon, _, _ := createIconFromResource.Call(uintptr(unsafe.Pointer(&coralIcon[22])), uintptr(len(coralIcon)-22), 1, 0x00030000, 32, 32, 0)
	if icon == 0 {
		icon, _, _ = loadIcon.Call(0, 32512)
	} else {
		defer destroyIcon.Call(icon)
	}
	class := windowClass{Size: uint32(unsafe.Sizeof(windowClass{})), Proc: windowCallback, Instance: module, ClassName: className, Icon: windows.Handle(icon), SmallIcon: windows.Handle(icon)}
	if result, _, err := registerClass.Call(uintptr(unsafe.Pointer(&class))); result == 0 {
		return fmt.Errorf("无法注册托盘窗口：%w", err)
	}
	t := &tray{instance: instance, url: server.BrowserURL(), dataDir: dataDir, logFile: logFile, cancel: cancel, result: make(chan error, 1)}
	currentTray = t
	defer func() { currentTray = nil }()
	window, _, err := createWindow.Call(0x80, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(windows.StringToUTF16Ptr("Coral 后台服务"))), 0x80000000, 0, 0, 0, 0, 0, 0, uintptr(module), 0)
	if window == 0 {
		return fmt.Errorf("无法创建托盘窗口：%w", err)
	}
	t.window = windows.Handle(window)
	t.icon = iconData{Size: uint32(unsafe.Sizeof(iconData{})), Window: t.window, ID: 1, Flags: 1 | 2 | 4 | 0x80, Callback: wmTray, Icon: windows.Handle(icon), Version: 4}
	copy(t.icon.Tip[:], windows.StringToUTF16("Coral · 正在运行"))
	if err := t.addIcon(); err != nil {
		destroyWindow.Call(window)
		return err
	}
	defer notifyIcon.Call(2, uintptr(unsafe.Pointer(&t.icon)))
	created, _, _ := registerWindowMessage.Call(uintptr(unsafe.Pointer(windows.StringToUTF16Ptr("TaskbarCreated"))))
	t.taskbarCreated = uint32(created)
	if timer, _, err := setTimer.Call(window, 1, 100, 0); timer == 0 {
		destroyWindow.Call(window)
		return fmt.Errorf("无法监听桌面操作：%w", err)
	}
	go func() {
		t.result <- server.Wait(ctx)
		postMessage.Call(window, wmServerStopped, 0, 0)
	}()
	if open {
		postMessage.Call(window, wmOpenBrowser, 0, 0)
	}
	var msg message
	for {
		result, _, err := getMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(result) == -1 {
			cancel()
			return fmt.Errorf("托盘消息处理失败：%w", err)
		}
		if result == 0 {
			break
		}
		translateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		dispatchMessage.Call(uintptr(unsafe.Pointer(&msg)))
	}
	return <-t.result
}

func (t *tray) addIcon() error {
	if result, _, err := notifyIcon.Call(0, uintptr(unsafe.Pointer(&t.icon))); result == 0 {
		return fmt.Errorf("无法显示 Coral 托盘图标：%w", err)
	}
	notifyIcon.Call(4, uintptr(unsafe.Pointer(&t.icon)))
	return nil
}

func (t *tray) open() {
	if t.stopping {
		return
	}
	if err := openPath(t.url); err != nil {
		log.Printf("打开浏览器失败：%v", err)
		showError("无法打开浏览器", "请安装或选择默认浏览器，然后打开：\n"+t.url)
	}
}
func (t *tray) stop() {
	if t.stopping {
		return
	}
	t.stopping = true
	clear(t.icon.Tip[:])
	copy(t.icon.Tip[:], windows.StringToUTF16("Coral · 正在退出"))
	notifyIcon.Call(1, uintptr(unsafe.Pointer(&t.icon)))
	t.cancel()
}
func (t *tray) menu() {
	menu, _, _ := createPopupMenu.Call()
	if menu == 0 {
		return
	}
	defer destroyMenu.Call(menu)
	items := []string{"打开 Coral", "打开数据目录", "查看日志", "退出 Coral"}
	for i, item := range items {
		flags := uintptr(0)
		if t.stopping {
			flags = 3
		}
		appendMenu.Call(menu, flags, uintptr(i+1), uintptr(unsafe.Pointer(windows.StringToUTF16Ptr(item))))
	}
	var cursor point
	getCursorPos.Call(uintptr(unsafe.Pointer(&cursor)))
	setForegroundWindow.Call(uintptr(t.window))
	selected, _, _ := trackPopupMenu.Call(menu, 0x100|2, uintptr(cursor.X), uintptr(cursor.Y), 0, uintptr(t.window), 0)
	postMessage.Call(uintptr(t.window), 0, 0, 0)
	var err error
	switch selected {
	case 1:
		t.open()
	case 2:
		err = openPath(t.dataDir)
	case 3:
		err = openPath(t.logFile)
	case 4:
		t.stop()
	}
	if err != nil {
		showError("无法打开", err.Error())
	}
}

func trayWindowProc(window uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	t := currentTray
	if t == nil {
		result, _, _ := defWindowProc.Call(window, uintptr(msg), wParam, lParam)
		return result
	}
	if msg == t.taskbarCreated && t.taskbarCreated != 0 {
		if err := t.addIcon(); err != nil {
			log.Print(err)
			t.stop()
		}
		return 0
	}
	switch msg {
	case wmOpenBrowser:
		t.open()
		return 0
	case wmTray:
		switch uint32(lParam) & 0xffff {
		case 0x0203, 0x0400, 0x0401:
			t.open()
		case 0x0205, 0x007b:
			t.menu()
		}
		return 0
	case wmTimer:
		if state, _ := windows.WaitForSingleObject(t.instance.quit, 0); state == windows.WAIT_OBJECT_0 {
			t.stop()
		}
		if state, _ := windows.WaitForSingleObject(t.instance.open, 0); state == windows.WAIT_OBJECT_0 {
			t.open()
		}
		return 0
	case wmClose:
		t.stop()
		return 0
	case wmQueryEndSession:
		return 1
	case wmEndSession:
		if wParam != 0 {
			t.stop()
		}
		return 0
	case wmServerStopped:
		destroyWindow.Call(window)
		return 0
	case wmDestroy:
		postQuitMessage.Call(0)
		return 0
	}
	result, _, _ := defWindowProc.Call(window, uintptr(msg), wParam, lParam)
	return result
}
