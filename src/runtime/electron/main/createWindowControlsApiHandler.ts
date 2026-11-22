import type { BrowserWindow } from "electron"

import { windowControlsMessageKey } from "../renderer/createWindowControlsApi.js"

import type { WindowControlsApi } from "../types.js"
import { promisifyReply } from "./promisifyReply.js"

/** Mostly for logging. Does not replace the action. */
export function createWindowControlsApiHandler(cb?: (win: BrowserWindow | undefined, action: "close" | "minimize" | "toggleMaximize" | "togglePin") => void): void {
	promisifyReply<
		WindowControlsApi
	>(windowControlsMessageKey, async (win, action) => {
		switch (action) {
			case "close":
				win?.close()
				break
			case "minimize":
				win?.minimize()
				break
			case "toggleMaximize":
				// eslint-disable-next-line no-console
				console.log(win?.isMaximized())
				win?.isMaximized() ? win?.unmaximize() : win?.maximize()
				break
			case "togglePin":
				win?.setAlwaysOnTop(!win?.isAlwaysOnTop())
				break
			default:
				throw new Error(`Invalid action: ${String(action as string)}`)
		}
		cb?.(win, action)
	})
}
