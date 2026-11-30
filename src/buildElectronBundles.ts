import type { useLogger } from "@nuxt/kit"
import type { Nuxt } from "@nuxt/schema"
import { createConstantCaseVariables } from "@witchcraft/nuxt-utils/utils"
import { defu } from "defu"
import fs from "node:fs/promises"
import path from "node:path"
import type { RollupOutput, RollupWatcher } from "rollup"
import type { ViteDevServer } from "vite"
import { build, startup } from "vite-plugin-electron"
import type { ElectronOptions } from "vite-plugin-electron"
import { notBundle } from "vite-plugin-electron/plugin"

import type { ModuleOptions } from "./module.js"

export async function buildElectronBundles({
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
	devUserDataDir,
	getViteDefines,
	getRuntimeConfig,
	viteServerPromise,
	viteServerUrl
}: {
	nuxt: Nuxt
	moduleName: string
	options: ModuleOptions
	logger: ReturnType<typeof useLogger>
	mainScriptPath: string
	preloadScriptPath: string
	srcDir: string
	electronBuildDir: string
	relativeElectronDir: string
	electronNuxtPublicDir: string
	electronRoute: string
	electronProdUrl: string
	isBundledElectronBuild: boolean
	useWatch: boolean
	autoOpen: boolean
	devUserDataDir: string | undefined
	getViteDefines: () => Promise<Record<string, any>>
	getRuntimeConfig: () => Record<string, any>
	viteServerPromise: Promise<ViteDevServer>
	viteServerUrl: Promise<string | undefined>
}): Promise<(RollupWatcher | RollupOutput | RollupOutput[])[]> {
	const viteConfig = await getViteDefines()

	const externalDeps: (string | RegExp)[] = []
	const appPackageJson = JSON.parse(await fs.readFile(path.join(nuxt.options.rootDir, "package.json"), "utf8"))
	const dependentNames: string[] = []
	for (const depSection of ["dependencies", "optionalDependencies", "peerDependencies"] as const) {
		for (const dep of Object.keys(appPackageJson[depSection] ?? {})) {
			// this module is always bundled so its baked values survive
			if (dep === moduleName || dependentNames.includes(dep)) { continue }
			dependentNames.push(dep)
		}
	}
	for (const entry of options.externalDeps?.(dependentNames) ?? dependentNames) {
		if (typeof entry === "string") {
			externalDeps.push(entry, new RegExp(`^${entry.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/.+)?$`))
		} else {
			externalDeps.push(entry)
		}
	}

	const electronRuntimeConfig = defu(
		options.electronOnlyRuntimeConfig,
		getRuntimeConfig()
	)
	const additionalElectronVariables = defu(
		options.additionalElectronVariables,
		(nuxt.options.electron === false ? {} : nuxt.options.electron.additionalElectronVariables)
	)
	const additionalViteDefinesToCopy = [
		...options.additionalViteDefinesToCopy,
		...(nuxt.options.electron === false ? [] : (nuxt.options.electron.additionalViteDefinesToCopy ?? []))
	]

	const copyFromVite = [
		"__NUXT_VERSION__",
		"process.dev",
		"import.meta.dev",
		"process.test",
		"import.meta.test",
		...additionalViteDefinesToCopy
	]

	// this is typed in app-electron/static.ts
	const electronVariables = {
		"process.electron": true,
		"import.meta.electron": true,
		...Object.fromEntries(copyFromVite.map(v => [v, viteConfig[v]])),
		...createConstantCaseVariables({
			// on windows the backslashes in the paths must be double escaped
			electronRoute: electronRoute.replaceAll("\\", "\\\\"),
			electronProdUrl: electronProdUrl.replaceAll("\\", "\\\\"),
			// all paths muxt be made relative to the build dir where electron will launch from in production
			electronNuxtDir: path.relative(electronBuildDir, relativeElectronDir).replaceAll("\\", "\\\\"),
			electronNuxtPublicDir: path.relative(electronBuildDir, electronNuxtPublicDir).replaceAll("\\", "\\\\"),
			electronBuildDir: path.relative(electronBuildDir, electronBuildDir).replaceAll("\\", "\\\\"),
			// nuxt's runtimeConfig cannot be used in electron's main since it's built seperately
			// also we must stringify ourselves since escaped double quotes are not preserved in the final output :/
			electronRuntimeConfig: JSON.stringify(electronRuntimeConfig).replaceAll("\\", "\\\\")
		}, "process.env."),
		...createConstantCaseVariables(
			additionalElectronVariables,
			"process.env.",
			{ autoquote: false }
		)
	}

	const electronViteOptions: ElectronOptions["vite"] = defu(
		{
			build: {
				// must be false or preload can get deleted when vite rebuilds
				emptyOutDir: false
			}
		},
		options.electronViteOptions,
		{
			build: {
				outDir: electronBuildDir,
				minify: false
			},
			define: electronVariables,
			resolve: {
				alias: nuxt.options.alias,
				extensions: [".mjs", ".js", ".ts", ".jsx", ".tsx", ".json", ".vue"]
			}
		}
	)
	// set after the merge, defu would union it with a value set in electronViteOptions
	electronViteOptions.build!.rollupOptions ??= {}
	electronViteOptions.build!.rollupOptions.external ??= externalDeps

	const electronCliArgs = [
		".",
		...(process.env.NODE_ENV !== "production"
			&& devUserDataDir
			? [
					"--dev-user-data-dir",
					devUserDataDir
				]
			: []),
		...(options.extraCliArgs ?? [])
	]

	const builds: ElectronOptions[] = [
		{
			entry: mainScriptPath,
			onStart: autoOpen
				? async () => {
					// vite-plugin-electron adds --no-electron to deal with dev server issues on some linux distros, but it's working for me and we don't want it
					// https://github.com/electron-vite/vite-plugin-electron/pull/57
					await startup([...electronCliArgs])
				}
				: undefined
		},
		...(
			options.usePreloadScript
				? [{
						entry: preloadScriptPath,
						onStart: async () => {
							(await viteServerPromise).hot.send({ type: "full-reload" })
						},
						build: {
							rollupOptions: {
								output: {
									inlineDynamicImports: true
								}
							}
						}
					}]
				: []
		)
	].map(entry => {
		const isPreload = entry.entry.includes("preload")
		return {
			vite: {
				mode: process.env.NODE_ENV,
				...electronViteOptions,
				build: {
					watch: useWatch
						? {
								include: [`${srcDir}/**/*`]
							}
						: null,
					lib: {
						entry: entry.entry,
						formats: isPreload ? ["cjs"] : ["es"],
						fileName: () => isPreload ? "[name].cjs" : "[name].mjs"
					},
					...electronViteOptions.build,
					rollupOptions: {
						...electronViteOptions.build?.rollupOptions,
						...(isPreload ? { external: [] } : {})
					}
				},
				plugins: [
					autoOpen
						? {
								name: "plugin-start-electron",
								async closeBundle() {
									void entry.onStart?.()
								}
							}
						: undefined,
					// not bundle breaks preload because it tries to required from node_modules
					// and sandboxed windows can't do that
					...(!isBundledElectronBuild && !isPreload ? [notBundle(options.notBundleOptions)] : []),
					...(electronViteOptions.plugins ?? [])
				]
			}
		}
	})

	logger.debug(builds)

	const devUrl = await viteServerUrl
	if (devUrl) {
		Object.assign(process.env, {
			VITE_DEV_SERVER_URL: devUrl.slice(0, -1)
		})
	}

	logger.debug({
		electronViteOptions,
		electronVariables,
		electronRuntimeConfig,
		electronCliArgs,
		devUrl
	})

	return Promise.all(builds.map(async config =>
		build(config)
			.then(res => {
				logger.info(`Build done.`)
				return res
			})
			.catch(err => {
				logger.error(`Build failed.`, err)
				process.exit(1)
			})))
}
