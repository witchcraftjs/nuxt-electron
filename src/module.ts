import { crop } from "@alanscodelog/utils/crop"
import { run } from "@alanscodelog/utils/run"
import {
	addComponentsDir,
	addImportsDir,
	addTemplate,
	createResolver,
	defineNuxtModule,
	extendRouteRules,
	useLogger,
	useRuntimeConfig
} from "@nuxt/kit"
import { nuxtRemoveUneededPages, nuxtRerouteOutputTo } from "@witchcraft/nuxt-utils/utils"
import fs from "node:fs/promises"
import path from "node:path"
import type { ViteConfig } from "nuxt/schema"
import type { RollupOutput, RollupWatcher } from "rollup"
import type { ViteDevServer } from "vite"
import { startup } from "vite-plugin-electron"
import type { ElectronOptions } from "vite-plugin-electron"
import type { notBundle } from "vite-plugin-electron/plugin"

import { buildElectronBundles } from "./buildElectronBundles.js"


// https://github.com/electron-vite/vite-plugin-electron/issues/251#issuecomment-2360153184
startup.exit = async () => {
	if ("electronApp" in process) {
		try {
			const app = process.electronApp as any
			app.removeAllListeners()
			process.kill(app.pid)
		} catch (e) {
			console.error("Could not kill electron instance/s.")

			console.error(e)
		}
	}
}

export interface ModuleOptions {
	srcDir: string
	/**
	 * The dir for building for electron. `.output` and `build` will be put in here, and also release (but that's left up to your electron packing configuration).
	 *
	 * @default ".dist/electron/"
	 */
	electronBuildDir: string
	/**
	 * The nuxt output dir when not building electron.
	 *
	 * @default ".dist/web/.output"
	 */
	nonElectronNuxtBuildDir: string
	/**
	 * The main route of the electron app. Electron will be pointed to this route.
	 *
	 * @default "/app"
	 */
	electronRoute: string
	/**
	 * Additional routes to include in the electron build. Note that "/" is always included as not including it was causing issues.
	 */
	additionalRoutes: string[]
	/** Extra cli arguments to launch electron with in dev mode */
	extraCliArgs: string[]
	/**
	 * If set, adds `--dev-user-data-dir ${devUserDataDir}` to the cli arguments in development mode.
	 *
	 * You will then need to parse this in main.ts, a `useDevDataDir` function is provided for this. This does not do any advanced parsing, just takes the next argument after `--dev-user-data-dir` so the path must not contain spaces.
	 * ```ts
	 * const userDataDir = useDevDataDir() ?? app.getPath("userData")
	 *
	 * @default "~~/.user-data-dir"
	 */
	devUserDataDir: string | null
	/**
	 * The script to run to build/pack the electron app.
	 *
	 * @default "npm run build:electron:pack"
	 */
	electronBuildPackScript: string
	/** Whether to enable the module. */
	enable: boolean
	/**
	 * Whether to auto-open electron. If undefined, is controlled by the AUTO_OPEN env variable instead (it should include the word `electron` to enable autoOpen).
	 *
	 * This only works in dev mode.
	 *
	 * @default undefined
	 */
	autoOpen: boolean
	/**
	 * Pass public runtime config options only for electron.
	 */
	electronOnlyRuntimeConfig: Record<string, any>
	/**
	 * Whether you're using a preload script.
	 *
	 * @default true
	 */
	usePreloadScript: boolean
	/**
	 * Pass custom vite options to the electron vite builder (e.g. wasm()) as they are not copied over from nuxt's vite config.
	 *
	 * Note that `build.emptyOutDir` cannot be changed, it must be false for the reloading to work.
	 */
	// importing the type from vite is causing build issues :/
	electronViteOptions: ElectronOptions["vite"]
	/**
	 * Deps to leave external in the electron main build. Receives the names derived from your package.json dependencies, optionalDependencies and peerDependencies, and returns the names (or regexes) to use. Names get a subpath matcher generated, regexes are passed through.
	 *
	 * Can be used to filter (and therefore bundle) some deps that are normally externalized.
	 *
	 * The module always removes itself from this list so it can be bundled (as it relies on the bundling to bake the STATIC runtime paths.
	 *
	 * Cannot be used in combination with `electronViteOptions.build.rollupOptions.external`. Only one or the other can be used.
	 */
	externalDeps?: (derivedNames: string[]) => (string | RegExp)[]
	notBundleOptions: Parameters<typeof notBundle>[0]
	/**
	 * Additional variables to "bake" into the electron build. Note these must be quoted if they are strings.
	 *
	 * You can set these as properties of STATIC, to make it clearer what they are.
	 *
	 * ```ts
	 * import { STATIC } from "@witchcraft/nuxt-electron/electron"
	 *
	 * // assuming electron.additionalElectronVariables.someVariable = `"some-var"`
	 *
	 * STATIC.SOME_VARIABLE = process.env.SOME_VARIABLE
	 *
	 * // becomes
	 * STATIC.SOME_VARIABLE = "some-var"
	 * ```
	 */
	additionalElectronVariables: Record<string, string>
	/**
	 * Additional vite defines to copy from the resolved vite config.
	 *
	 * The module copies the following defines from nuxt's vite config for the electron vite config:
	 *
	 * ```
	 * __NUXT_VERSION__
	 * process.dev
	 * import.meta.dev
	 * process.test
	 * import.meta.test
	 *```
	 * And the following are also added:
	 * ```
	 * import.meta.electron (true from main, false elsewhere)
	 * process.electron (true from main, false elsewhere)
	 * ```
	 *
	 * They will only be true for files that might be imported by main only. For renderer/client side use `isElectron()` instead. We cannot define them on the client side because during dev they would be wrong (electorn is always pointing to the same page as the server).
	 *
	 */
	additionalViteDefinesToCopy: string[]
}

export default defineNuxtModule<ModuleOptions>({
	meta: {
		name: "electron",
		configKey: "electron"
	},
	// Default configuration options of the Nuxt module
	defaults: {
		srcDir: "~~/app-electron",
		electronBuildDir: "~~/.dist/electron",
		nonElectronNuxtBuildDir: "~~/.dist/web/.output",
		devUserDataDir: undefined,
		electronRoute: "/app",
		autoOpen: process.env.AUTO_OPEN?.includes("electron"),
		electronBuildPackScript: "npm run build:electron:pack",
		additionalRoutes: [],
		extraCliArgs: [],
		enable: true,
		electronOnlyRuntimeConfig: {},
		usePreloadScript: true,
		electronViteOptions: {},
		additionalElectronVariables: {},
		additionalViteDefinesToCopy: [],
		notBundleOptions: {}
	},
	moduleDependencies: {
		"@witchcraft/ui/nuxt": {
			version: "^0.5.0"
		}
	},
	async setup(options, nuxt) {
		// if the user explicitly sets it to null we want it to stay null
		if (options.devUserDataDir === undefined) {
			options.devUserDataDir = "~~/.user-data-dir"
		}

		if (!options.enable) { return }
		const moduleName = "@witchcraft/nuxt-electron"
		const logger = useLogger(moduleName)

		if (
			options.externalDeps !== undefined
			&& options.electronViteOptions?.build?.rollupOptions?.external !== undefined
		) {
			logger.error(`[${moduleName}]: externalDeps and electronViteOptions.build.rollupOptions.external can't be used at the same time, the rollup option always wins. Set one or the other but not both.`)
		}
		const { resolvePath, resolve } = createResolver(import.meta.url)

		addComponentsDir({
			global: true,
			path: resolve("runtime/components")
		})

		addTemplate({
			filename: "witchcraft-electron.css",
			write: true,
			getContents: () => crop`
				@source "${resolve("runtime/components")}";
			`
		})

		const isDev = nuxt.options.dev
		const srcDir = await resolvePath(options.srcDir, nuxt.options.alias)
		const nonElectronNuxtBuildDir = await resolvePath(options.nonElectronNuxtBuildDir, nuxt.options.alias)

		// at this point they are made relative to the nuxt dir
		// for passing to electron we make them relative to main
		const electronRootBuildDir = await resolvePath(options.electronBuildDir, nuxt.options.alias)
		const relativeElectronDir = path.relative(nuxt.options.rootDir, electronRootBuildDir)
		// must be relative
		const electronNuxtDir = path.join(relativeElectronDir, ".output")
		// must be relative
		const electronBuildDir = path.join(relativeElectronDir, "build")
		const electronProdUrl = `${options.electronRoute}/index.html`
		const electronRoute = options.electronRoute

		const electronNuxtPublicDir = path.join(electronNuxtDir, "public")
		const mainScriptPath = path.join(srcDir, "main.ts")
		const preloadScriptPath = path.join(srcDir, "preload.ts")

		const hasMainScript = await fs.stat(mainScriptPath).then(() => true).catch(() => false)
		const hasPreloadScript = !options.usePreloadScript || await fs.stat(preloadScriptPath).then(() => true).catch(() => false)

		const hasScripts = hasMainScript && hasPreloadScript
		// also needed because during prepare for the module, they won't exist in the module dir
		if (!hasScripts) {
			logger.warn(`Missing electron scripts: ${[hasMainScript ? "" : "main.ts", hasPreloadScript ? "" : "preload.ts"].join(", ")}. Skipping electron build.`)
		}

		const isElectronBuild = process.env.BUILD_ELECTRON === "true" && hasScripts
		const isElectronOnlyBuild = process.env.BUILD_ELECTRON === "only" && hasScripts
		const isBundledElectronBuild = isElectronBuild || isElectronOnlyBuild
		const skipElectronPack = !isElectronBuild || process.env.SKIP_ELECTRON_PACK === "true"

		const autoOpen = !!(options.autoOpen && hasScripts && isDev)
		const useWatch = nuxt.options.dev

		const devUserDataDir = options.devUserDataDir && await resolvePath(options.devUserDataDir, nuxt.options.alias)
		if (devUserDataDir) {
			if (!await fs.stat(devUserDataDir).then(() => true).catch(() => false)) {
				await fs.mkdir(devUserDataDir, {
					recursive: true
				})
			}
		}

		logger.debug({
			isDev,
			useWatch,
			srcDir,
			prodNonElectronNuxtDir: nonElectronNuxtBuildDir,
			electronRootBuildDir,
			relativeElectronDir,
			electronNuxtDir,
			electronBuildDir,
			electronProdUrl,
			electronRoute,
			electronNuxtPublicDir,
			mainScriptPath,
			preloadScriptPath,
			isElectronBuild,
			skipElectronPack,
			autoOpen,
			devUserDataDir,
			isElectronOnlyBuild
		})

		let resolveGetViteServer: (res: ViteDevServer) => void

		const viteServerPromise = new Promise<ViteDevServer>(resolve => {
			resolveGetViteServer = resolve
		})
		nuxt.hook("vite:serverCreated", server => {
			logger.info(`Resolved vite server.`)
			resolveGetViteServer(server as any)
		})

		const viteServerUrl = new Promise<string | undefined>(resolve => {
			if (isElectronOnlyBuild) resolve(undefined)
			nuxt.hook("build:before", () => {
				resolve(undefined)
			})
			nuxt.hook("listen", (_server, listener) => {
				logger.info(`Resolved server url.`, listener.url)
				// listener does not have a type! :/
				resolve(listener.url as string)
			})
		})

		const viteConfigPromise = new Promise<ViteConfig>(resolve => {
			nuxt.hook("vite:configResolved", config => {
				resolve(config)
			})
		})

		let maybeWatchers: (RollupWatcher | RollupOutput | RollupOutput[])[]
		let started = false

		nuxt.hook("vite:extendConfig", config => {
			// @ts-expect-error it's both readonly and possible undefined???
			config.define ??= {}
			config.define["import.meta.electron"] = "false"
			config.define["process.electron"] = "false"
		})

		const getViteDefines = isElectronOnlyBuild
			? async () => ({
				"process.dev": nuxt.options.dev,
				"import.meta.dev": nuxt.options.dev,
				"process.test": nuxt.options.test,
				"import.meta.test": nuxt.options.test,
				__NUXT_VERSION__: JSON.stringify(nuxt._version),
				...nuxt.options.vite?.define
			})
			: async () => (await viteConfigPromise).define ?? {}

		const getRuntimeConfig = (): Record<string, any> => nuxt.runWithContext(() => useRuntimeConfig()).public

		const buildElectron = async (): Promise<void> => {
			if (maybeWatchers || started) return

			started = true

			maybeWatchers = await buildElectronBundles({
				nuxt,
				moduleName,
				options,
				logger,
				mainScriptPath,
				preloadScriptPath,
				srcDir,
				electronBuildDir,
				relativeElectronDir,
				electronNuxtPublicDir,
				electronRoute,
				electronProdUrl,
				isBundledElectronBuild,
				useWatch,
				autoOpen,
				devUserDataDir: devUserDataDir ?? undefined,
				getViteDefines,
				getRuntimeConfig,
				viteServerPromise,
				viteServerUrl
			})

			if (useWatch) {
				for (const maybeWatcher of maybeWatchers) {
					if (maybeWatcher && "on" in maybeWatcher) {
						maybeWatcher.on("change", e => {
							logger.info(`Detected change in: ${e}`)
						})
					}
				}
			}
		}

		if (autoOpen) {
			nuxt.hook("close", async () => {
				logger.info(`Killing`)
				await startup?.exit()
			})

			nuxt.hook("restart", async () => {
				logger.info(`Killing and Restarting`)
				await startup?.exit()
			})
		}

		logger.info(`Building Electron: ${isBundledElectronBuild}`)
		if (isElectronBuild) {
			// completely disable prefetching
			// https://github.com/nuxt/nuxt/issues/18376#issuecomment-1431318970
			nuxt.hook("build:manifest", manifest => {
				for (const key of Object.keys(manifest)) {
					manifest[key]!.dynamicImports = []
				}
			})

			// the "/" is not technically needed but only if we properly split the chunks by pages and that was causing issues
			nuxtRemoveUneededPages(nuxt, ["/", electronRoute, ...options.additionalRoutes!])

			nuxt.options.router.options ??= {}
			nuxt.options.router.options.hashMode = false

			// its not a smart merge or anything, so we need to override both possibilities
			extendRouteRules(electronRoute, {
				prerender: true
			}, { override: true })

			extendRouteRules(`${electronRoute}/**`, {
				prerender: true
			}, { override: true })

			for (const route of options.additionalRoutes) {
				extendRouteRules(route, {
					prerender: true
				// allow user to set something else and use a spa
				}, { override: false })
			}


			/* Nuxt in build mode won't generate this. And we need build mode so api calls aren't baked in. */
			nuxt.hook("prerender:routes", ({ routes }) => {
				for (const route of ["/404.html"]) {
					routes.add(route)
				}
			})


			nuxtRerouteOutputTo(nuxt, electronNuxtDir)

			// the build:done hook doesn't work as nitro seems to build after
			nuxt.hook("close", async () => {
				logger.info(`Building Electron`)
				await buildElectron()
				if (!skipElectronPack) {
					logger.info(`Packing Electron`)
					const buildCommand = run(options.electronBuildPackScript, {
						stdio: "inherit"
					})

					await buildCommand.promise
						.catch(err => { logger.error("Error building electron.", err); process.exit(1) })
				} else {
					logger.info(`Skipping Electron Pack`)
				}
				logger.info(`Done Building Electron`)
			})
		} else if (isElectronOnlyBuild) {
			nuxt.hook("ready", async () => {
				logger.info(`Building Electron bundles`)
				await buildElectron()
				logger.info(`Done Building Electron bundles`)
			})
		} else {
			if (isDev) {
				nuxt.hook("ready", async () => {
					logger.info("electron - ready")
					void buildElectron()
				})
				logger.info(`Watching Electron`)
			} else {
				logger.info(`Skipping Electron Build`)
			}
			const nuxtOutputDir = nuxt.options.nitro?.output?.dir
			if (nuxtOutputDir === undefined || nuxtOutputDir === ".output") {
				logger.warn(crop`Nitro output dir is not set or set to the default, it's suggested you set it to the following when using nuxt-electron:
					nitro: {
						output: ".dist/web/.output",
						serverDir: ".dist/web/.output/server"
						publicDir: ".dist/web/.output/public"
					}
				.`)
			}
		}

		addImportsDir(resolve("runtime/utils"))
	}
})
