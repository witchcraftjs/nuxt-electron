#!/usr/bin/env node

import { loadNuxt } from "@nuxt/kit"

const cwdArg = process.argv.find(arg => arg.startsWith("--cwd="))
const cwdIndex = process.argv.indexOf("--cwd")
const cwd = cwdArg?.slice("--cwd=".length) ?? (cwdIndex === -1 ? process.cwd() : process.argv[cwdIndex + 1])

if (!cwd) throw new Error("nuxt-electron-build-bundles: --cwd needs a directory.")

process.env.NODE_ENV ??= "production"
process.env.BUILD_ELECTRON = "only"
process.env.SKIP_ELECTRON_PACK ??= "true"

const nuxt = await loadNuxt({
	cwd,
	dev: false,
	ready: true
})

await nuxt.close()
