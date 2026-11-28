import { ipcMain } from "electron"

import type { ElectronIpcMessages } from "../types.js"

/**
 * Registers a type safe invoke handler for an api path.
 *
 * Electron allows only one invoke handler per path, so registering the same path twice throws by default. Set `replace` when re-registration is intentional and the newest handler should win.
 */
export function handleApi<
	TFullPath extends keyof ElectronIpcMessages,
	TFunction extends ElectronIpcMessages[TFullPath]["func"]
>(
	path: TFullPath,
	// it can return a plain value or a promise that will resolve to that value
	// since it's promisified anyways
	cb: (event: Electron.IpcMainInvokeEvent, ...args: Parameters<TFunction>) => ReturnType<TFunction> | Awaited<ReturnType<TFunction>>,
	options: {
		/** Removes any existing handler before registering this one. Defaults to false. */
		replace?: boolean
	} = {}
): void {
	if (options.replace) ipcMain.removeHandler(path)
	ipcMain.handle(path, cb)
}
