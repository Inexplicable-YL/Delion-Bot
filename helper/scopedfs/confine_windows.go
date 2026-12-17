//go:build windows

package main

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	tokenAssignPrimary        = 0x0001
	tokenDuplicate            = 0x0002
	tokenQuery                = 0x0008
	tokenAdjustDefault        = 0x0080
	maxAllowed                = 0x02000000
	disableMaxPrivilege       = 0x0001
	writeRestricted           = 0x0008
	securityImpersonation     = 2
	tokenPrimary              = 1
	createUnicodeEnvironment  = 0x00000400
	createSuspended           = 0x00000004
	startfUseStdHandles       = 0x00000100
	jobObjectExtendedLimit    = 9
	jobObjectLimitKillOnClose = 0x00002000
	sandboxUnavailableExit    = 127
	seFileObject              = 1
	daclSecurityInformation   = 0x00000004
	grantAccess               = 1
	inheritContainersObjects  = 0x00000003
	trusteeIsSid              = 0
	fileAccessMask            = 0x001301FF
	tokenDefaultDaclClass     = 6
	genericAll                = 0x10000000
	accessAllowedAceType      = 0
	aclSizeInformationClass   = 2
	aceHeaderBytes            = 4
	aceMaskBytes              = 4
)

var kernel32 = syscall.NewLazyDLL("kernel32.dll")

type jobLimits struct {
	processTime, jobTime                                       int64
	flags                                                      uint32
	minimumWorkingSet, maximumWorkingSet                       uintptr
	activeProcessLimit                                         uint32
	affinity                                                   uintptr
	priority, scheduling                                       uint32
	ioCounters                                                 [6]uint64
	processMemory, jobMemory, peakProcessMemory, peakJobMemory uintptr
}

var advapi32 = syscall.NewLazyDLL("advapi32.dll")

type tokenGroups struct {
	count  uint32
	groups [1]syscall.SIDAndAttributes
}

type trusteeW struct {
	operation       uint32
	padding         uint32
	multipleTrustee uintptr
	form            uint32
	kind            uint32
	name            uintptr
}

type explicitAccessW struct {
	permissions uint32
	mode        uint32
	inheritance uint32
	padding     uint32
	trustee     trusteeW
}

type aceHeader struct {
	aceType  byte
	aceFlags byte
	aceSize  uint16
}

type aclSizeInformation struct {
	aceCount   uint32
	bytesInUse uint32
	bytesFree  uint32
}

type tokenDefaultDacl struct {
	acl uintptr
}

func fail(format string, arguments ...any) {
	fmt.Fprintf(os.Stderr, "delion-sandbox: %s\n", fmt.Sprintf(format, arguments...))
	os.Exit(sandboxUnavailableExit)
}

func processStartMain(rawPID string) {
	const processQueryLimitedInformation = 0x1000
	pid, err := strconv.ParseUint(rawPID, 10, 32)
	if err != nil {
		os.Exit(1)
	}
	process, err := syscall.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if err != nil {
		os.Exit(1)
	}
	var created, exited, kernel, user syscall.Filetime
	err = syscall.GetProcessTimes(process, &created, &exited, &kernel, &user)
	syscall.CloseHandle(process)
	if err != nil {
		os.Exit(1)
	}
	fmt.Println(time.Unix(0, created.Nanoseconds()).UTC().Format("2006-01-02T15:04:05.0000000Z"))
}

func confineMain(args []string) {
	mode := ""
	workspace := ""
	var roots []string
	index := 0
	for index < len(args) {
		if args[index] == "--" {
			index++
			break
		}
		switch args[index] {
		case "--mode":
			if index+1 >= len(args) {
				fail("--mode 缺少取值")
			}
			mode = args[index+1]
			index += 2
		case "--workspace":
			if index+1 >= len(args) {
				fail("--workspace 缺少取值")
			}
			workspace = args[index+1]
			index += 2
		case "--root":
			if index+1 >= len(args) {
				fail("--root 缺少取值")
			}
			roots = append(roots, args[index+1])
			index += 2
		default:
			fail("未知参数 %s", args[index])
		}
	}
	if mode != "read-only" && mode != "workspace-write" {
		fail("无效的沙箱模式 %q", mode)
	}
	if workspace == "" || len(args[index:]) == 0 {
		fail("缺少工作目录或命令")
	}
	workspace, err := absoluteDirectory(workspace)
	if err != nil {
		fail("工作目录不可用: %v", err)
	}
	writable := []string{}
	if mode == "workspace-write" {
		seen := map[string]bool{strings.ToLower(workspace): true}
		writable = append(writable, workspace)
		for _, root := range roots {
			resolved, err := absoluteDirectory(root)
			if err != nil {
				fail("可写目录不可用: %v", err)
			}
			if seen[strings.ToLower(resolved)] {
				continue
			}
			seen[strings.ToLower(resolved)] = true
			writable = append(writable, resolved)
		}
	}

	capability := sandboxSID(workspace, mode)
	if mode == "workspace-write" {
		for _, root := range writable {
			if err := grantWrite(root, capability); err != nil {
				fail("无法授予写入权限: %v", err)
			}
		}
	}
	var temp string
	if mode == "workspace-write" {
		temp, err = privateTemp(capability)
		if err != nil {
			fail("无法建立私有临时目录: %v", err)
		}
	}
	token, err := restrictedToken(capability)
	if err != nil {
		fail("无法建立受限令牌: %v", err)
	}
	defer token.Close()
	environment := environmentBlock(temp)
	commandLine := composeCommandLine(args[index:])
	code, err := spawnRestricted(token, commandLine, workspace, environment)
	if err != nil {
		fail("无法启动受限命令: %v", err)
	}
	if temp != "" {
		os.RemoveAll(temp)
	}
	os.Exit(int(code))
}

func absoluteDirectory(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	abs = filepath.Clean(abs)
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("不是目录")
	}
	return abs, nil
}

func sandboxSID(workspace string, mode string) *syscall.SID {
	digest := sha256.Sum256([]byte(strings.ToLower(workspace) + "\x00" + mode))
	values := make([]string, 4)
	for index := range values {
		values[index] = fmt.Sprint(binary.LittleEndian.Uint32(digest[index*4 : index*4+4]))
	}
	sid, err := syscall.StringToSid("S-1-5-21-" + strings.Join(values, "-"))
	if err != nil {
		fail("无法派生沙箱标识: %v", err)
	}
	return sid
}

func composeCommandLine(argv []string) string {
	if len(argv) >= 3 && commandShell(argv[0]) {
		for index, argument := range argv {
			if !strings.EqualFold(argument, "/c") && !strings.EqualFold(argument, "/k") {
				continue
			}
			prefix := make([]string, 0, index+1)
			for _, part := range argv[:index+1] {
				prefix = append(prefix, syscall.EscapeArg(part))
			}
			return strings.Join(prefix, " ") + ` "` + strings.Join(argv[index+1:], " ") + `"`
		}
	}
	escaped := make([]string, 0, len(argv))
	for _, argument := range argv {
		escaped = append(escaped, syscall.EscapeArg(argument))
	}
	return strings.Join(escaped, " ")
}

func commandShell(program string) bool {
	switch strings.ToLower(filepath.Base(program)) {
	case "cmd", "cmd.exe":
		return true
	default:
		return false
	}
}

func grantWrite(root string, capability *syscall.SID) error {
	path, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		return err
	}
	var owner, group, dacl, sacl, descriptor uintptr
	if status, _, _ := advapi32.NewProc("GetNamedSecurityInfoW").Call(
		uintptr(unsafe.Pointer(path)), seFileObject, daclSecurityInformation,
		uintptr(unsafe.Pointer(&owner)), uintptr(unsafe.Pointer(&group)),
		uintptr(unsafe.Pointer(&dacl)), uintptr(unsafe.Pointer(&sacl)),
		uintptr(unsafe.Pointer(&descriptor)),
	); status != 0 {
		return fmt.Errorf("读取目录权限失败: %w", syscall.Errno(status))
	}
	defer kernel32.NewProc("LocalFree").Call(descriptor)
	if aclGrants(dacl, capability) {
		return nil
	}
	entry := explicitAccessW{
		permissions: fileAccessMask,
		mode:        grantAccess,
		inheritance: inheritContainersObjects,
		trustee: trusteeW{
			form: trusteeIsSid,
			name: uintptr(unsafe.Pointer(capability)),
		},
	}
	var acl uintptr
	if status, _, _ := advapi32.NewProc("SetEntriesInAclW").Call(
		1, uintptr(unsafe.Pointer(&entry)), dacl, uintptr(unsafe.Pointer(&acl)),
	); status != 0 {
		return fmt.Errorf("构造目录权限失败: %w", syscall.Errno(status))
	}
	defer kernel32.NewProc("LocalFree").Call(acl)
	if status, _, _ := advapi32.NewProc("SetNamedSecurityInfoW").Call(
		uintptr(unsafe.Pointer(path)), seFileObject, daclSecurityInformation, 0, 0, acl, 0,
	); status != 0 {
		return fmt.Errorf("写入目录权限失败: %w", syscall.Errno(status))
	}
	return nil
}

func aclGrants(dacl uintptr, capability *syscall.SID) bool {
	if dacl == 0 {
		return true
	}
	var info aclSizeInformation
	if ok, _, _ := advapi32.NewProc("GetAclInformation").Call(
		dacl, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info), aclSizeInformationClass,
	); ok == 0 {
		return false
	}
	for index := uint32(0); index < info.aceCount; index++ {
		var ace unsafe.Pointer
		if ok, _, _ := advapi32.NewProc("GetAce").Call(dacl, uintptr(index), uintptr(unsafe.Pointer(&ace))); ok == 0 || ace == nil {
			continue
		}
		header := (*aceHeader)(ace)
		if header.aceType != accessAllowedAceType || int(header.aceSize) < aceHeaderBytes+aceMaskBytes+8 {
			continue
		}
		mask := *(*uint32)(unsafe.Add(ace, aceHeaderBytes))
		if mask&fileAccessMask != fileAccessMask {
			continue
		}
		if ok, _, _ := advapi32.NewProc("EqualSid").Call(
			uintptr(unsafe.Add(ace, aceHeaderBytes+aceMaskBytes)), uintptr(unsafe.Pointer(capability)),
		); ok != 0 {
			return true
		}
	}
	return false
}

func privateTemp(capability *syscall.SID) (string, error) {
	root, err := os.MkdirTemp("", "delion-sandbox-")
	if err != nil {
		return "", err
	}
	if err := grantWrite(root, capability); err != nil {
		os.RemoveAll(root)
		return "", err
	}
	return root, nil
}

func restrictedToken(capability *syscall.SID) (syscall.Token, error) {
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		return 0, err
	}
	var current syscall.Token
	if err := syscall.OpenProcessToken(process, tokenDuplicate|tokenQuery|tokenAssignPrimary|tokenAdjustDefault, &current); err != nil {
		return 0, err
	}
	defer current.Close()
	var primary syscall.Token
	ok, _, callErr := advapi32.NewProc("DuplicateTokenEx").Call(
		uintptr(current), maxAllowed, 0, securityImpersonation, tokenPrimary, uintptr(unsafe.Pointer(&primary)),
	)
	if ok == 0 {
		return 0, callErr
	}
	defer primary.Close()
	logonInfo, err := tokenInformation(primary, syscall.TokenLogonSid)
	if err != nil {
		return 0, err
	}
	logon := (*tokenGroups)(unsafe.Pointer(&logonInfo[0]))
	if logon.count == 0 {
		return 0, errors.New("令牌缺少登录会话标识")
	}
	everyone, err := syscall.StringToSid("S-1-1-0")
	if err != nil {
		return 0, err
	}
	restricted := []syscall.SIDAndAttributes{
		{Sid: capability},
		{Sid: logon.groups[0].Sid},
		{Sid: everyone},
	}
	var token syscall.Token
	ok, _, callErr = advapi32.NewProc("CreateRestrictedToken").Call(
		uintptr(primary), disableMaxPrivilege|writeRestricted, 0, 0, 0, 0, uintptr(len(restricted)), uintptr(unsafe.Pointer(&restricted[0])), uintptr(unsafe.Pointer(&token)),
	)
	runtime.KeepAlive(logonInfo)
	if ok == 0 {
		return 0, callErr
	}
	if err := allowOwnObjects(token, capability); err != nil {
		token.Close()
		return 0, err
	}
	return token, nil
}

func tokenInformation(token syscall.Token, class uint32) ([]byte, error) {
	size := uint32(256)
	for {
		buffer := make([]byte, size)
		err := syscall.GetTokenInformation(token, class, &buffer[0], uint32(len(buffer)), &size)
		if err == syscall.ERROR_INSUFFICIENT_BUFFER {
			continue
		}
		if err != nil {
			return nil, err
		}
		return buffer, nil
	}
}

func allowOwnObjects(token syscall.Token, capability *syscall.SID) error {
	defaultInfo, err := tokenInformation(token, tokenDefaultDaclClass)
	if err != nil {
		return err
	}
	original := (*tokenDefaultDacl)(unsafe.Pointer(&defaultInfo[0]))
	entry := explicitAccessW{
		permissions: genericAll,
		mode:        grantAccess,
		trustee: trusteeW{
			form: trusteeIsSid,
			name: uintptr(unsafe.Pointer(capability)),
		},
	}
	var acl uintptr
	status, _, _ := advapi32.NewProc("SetEntriesInAclW").Call(
		1, uintptr(unsafe.Pointer(&entry)), original.acl, uintptr(unsafe.Pointer(&acl)),
	)
	runtime.KeepAlive(defaultInfo)
	if status != 0 {
		return fmt.Errorf("构造令牌权限失败: %w", syscall.Errno(status))
	}
	defer kernel32.NewProc("LocalFree").Call(acl)
	info := tokenDefaultDacl{acl: acl}
	if ok, _, callErr := advapi32.NewProc("SetTokenInformation").Call(
		uintptr(token), tokenDefaultDaclClass, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info),
	); ok == 0 {
		return fmt.Errorf("设置令牌权限失败: %w", callErr)
	}
	return nil
}

func environmentBlock(temp string) []uint16 {
	keep := map[string]bool{
		"PATH": true, "PATHEXT": true, "SYSTEMROOT": true, "SYSTEMDRIVE": true, "WINDIR": true,
		"COMSPEC": true, "USERPROFILE": true, "APPDATA": true, "LOCALAPPDATA": true,
		"HOMEDRIVE": true, "HOMEPATH": true, "PROGRAMDATA": true, "PROGRAMFILES": true,
		"PROGRAMFILES(X86)": true, "NUMBER_OF_PROCESSORS": true, "PROCESSOR_ARCHITECTURE": true,
		"OS": true, "USERNAME": true, "USERDOMAIN": true, "LANG": true, "TZ": true,
	}
	values := map[string]string{}
	for _, entry := range os.Environ() {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || !keep[strings.ToUpper(name)] {
			continue
		}
		values[name] = value
	}
	if temp != "" {
		values["TEMP"] = temp
		values["TMP"] = temp
	}
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	var block []uint16
	for _, name := range names {
		block = append(block, syscall.StringToUTF16(name+"="+values[name])...)
	}
	return append(block, 0)
}

func singleProcessJobWithTree() (syscall.Handle, error) {
	job, _, callErr := kernel32.NewProc("CreateJobObjectW").Call(0, 0)
	if job == 0 {
		return 0, callErr
	}
	limits := jobLimits{flags: jobObjectLimitKillOnClose}
	ok, _, callErr := kernel32.NewProc("SetInformationJobObject").Call(
		job, jobObjectExtendedLimit, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits),
	)
	if ok == 0 {
		syscall.CloseHandle(syscall.Handle(job))
		return 0, callErr
	}
	return syscall.Handle(job), nil
}

func spawnRestricted(token syscall.Token, commandLine, directory string, environment []uint16) (uint32, error) {
	job, err := singleProcessJobWithTree()
	if err != nil {
		return 0, err
	}
	defer syscall.CloseHandle(job)
	info := syscall.StartupInfo{}
	info.Cb = uint32(unsafe.Sizeof(info))
	info.Flags = startfUseStdHandles
	info.StdInput, _ = syscall.GetStdHandle(syscall.STD_INPUT_HANDLE)
	info.StdOutput, _ = syscall.GetStdHandle(syscall.STD_OUTPUT_HANDLE)
	info.StdErr, _ = syscall.GetStdHandle(syscall.STD_ERROR_HANDLE)
	var process syscall.ProcessInformation
	line, err := syscall.UTF16PtrFromString(commandLine)
	if err != nil {
		return 0, err
	}
	current, err := syscall.UTF16PtrFromString(directory)
	if err != nil {
		return 0, err
	}
	ok, _, callErr := advapi32.NewProc("CreateProcessAsUserW").Call(
		uintptr(token), 0, uintptr(unsafe.Pointer(line)), 0, 0, 1,
		createUnicodeEnvironment|createSuspended,
		uintptr(unsafe.Pointer(&environment[0])), uintptr(unsafe.Pointer(current)),
		uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(&process)),
	)
	if ok == 0 {
		return 0, callErr
	}
	defer syscall.CloseHandle(process.Thread)
	defer syscall.CloseHandle(process.Process)
	if assigned, _, assignErr := kernel32.NewProc("AssignProcessToJobObject").Call(uintptr(job), uintptr(process.Process)); assigned == 0 {
		syscall.TerminateProcess(process.Process, sandboxUnavailableExit)
		return 0, assignErr
	}
	if resumed, _, resumeErr := kernel32.NewProc("ResumeThread").Call(uintptr(process.Thread)); resumed == ^uintptr(0) {
		syscall.TerminateProcess(process.Process, sandboxUnavailableExit)
		return 0, resumeErr
	}
	syscall.WaitForSingleObject(process.Process, syscall.INFINITE)
	var code uint32
	if err := syscall.GetExitCodeProcess(process.Process, &code); err != nil {
		return 0, err
	}
	return code, nil
}
