import { keys } from "@alanscodelog/utils/keys"
import { pick } from "@alanscodelog/utils/pick"
import type { Protocol, Session } from "electron"
import { net } from "electron"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"

// what we're storing is pretty small (Record<string, path>) but just to be safe
/**
 * Stores file paths and proxy route URLs with an expiration time.
 * Expired entries are lazily deleted on read and periodically cleaned on write.
 */
class TtlCache<TK, TV> {
	map = new Map<TK, { value: TV, expiry: number }>()
	ttlMs: number

	/* 5 minutes by default */
	constructor(ttlMs: number = 5 * 60 * 1000) {
		this.ttlMs = ttlMs
	}

	get(key: TK): TV | undefined {
		const entry = this.map.get(key)
		if (!entry) return undefined
		if (Date.now() > entry.expiry) {
			this.map.delete(key)
			return undefined
		}
		return entry.value
	}

	set(key: TK, value: TV): void {
		this.map.set(key, { value, expiry: Date.now() + this.ttlMs })
		// clean up expired entries (every 100 writes) to prevent unbounded growth
		if (this.map.size % 100 === 0) this.#cleanup()
	}

	#cleanup(): void {
		const now = Date.now()
		for (const [key, entry] of this.map) {
			if (now > entry.expiry) this.map.delete(key)
		}
	}
}

export const cache = new TtlCache<string, string | undefined>()
export const proxyCache = new TtlCache<string, string | undefined>()

async function getPathToServe(
	originalPath: string,
	pathWithIndexHtml: string,
	requestUrl: string,
	logger?: {
		trace: (...args: any[]) => void
	}
): Promise<string | undefined> {
	const stats = await fs.stat(originalPath).catch(() => undefined)

	if (logger) {
		logger.trace({
			ns: "main:createProxiedProtocolHandler:stats",
			requestUrl,
			exists: !!stats,
			isFile: stats?.isFile(),
			isDirectory: stats?.isDirectory()
		})
	}
	// if file exists get the file, if path/index.html exists get that
	const pathToServe = stats !== undefined
		? stats.isFile()
			? originalPath
			: stats.isDirectory()
				? (await fs.stat(pathWithIndexHtml).catch(() => undefined))?.isFile()
						? pathWithIndexHtml
						: undefined
				: undefined
		: undefined
	return pathToServe
}

type Cacheable = { get(key: string): string | undefined, set(key: string, value: string | undefined): void }
async function getFromCacheOr(cache: Cacheable, key: string, fn: (key: string) => Promise<string | undefined> | string | undefined, logger?: {	trace: (...args: any[]) => void }): Promise<string | undefined> {
	let result = cache.get(key)
	if (result) {
		if (logger) {
			logger.trace({
				ns: "main:createProxiedProtocolHandler:cacheHit",
				requestUrl: key,
				result
			})
		}
		return result
	}
	result = await fn(key)
	if (result) {
		cache.set(key, result)
	}
	return result
}

export function createProxiedProtocolHandler(
	/** `protocol` or `session.protocol` depending on if you're using paritions with your windows or not, regular `protocol` only registers the handler for the default parition. */
	protocol: Protocol,
	protocolName: string = "app",
	basePath: string,
	/**
	 * If any route starts with one of these keys, it will get rerouted to the given value.
	 *
	 * At least `/api` should be added for a basic nuxt app to work correctly.
	 *
	 * The longest key matched will be used.
	 *
	 * ```ts
	 * routeProxies: {
	 * 	"/api": "http://localhost:3000", // turns into http://localhost:3000/api
	 * 	// for more control, for example: to proxy /your/path to some other path while removing the /your/path part:
	 * 	"/your/path": {
	 * 		url: "http://some-site.com",
	 * 		convertPath: (proxyKey, url, requestPath) => url + requestPath.slice(proxyKey.length)
	 * 	}
	 * 	// to ignore a path
	 * 	"/ignore/some/path": {
	 * 		ignore: true
	 * 	}
	 * }
	 * ```
	 */
	routeProxies: Record<
		string,
		| string
		| {
			url: string
			/** Override how the path is merged with the url. The default literally just concatenates url + path. */
			convertPath?: (proxyKey: string, url: string, requestPath: string, query: string) => string
			ignore?: false
		}
		|	{
			url: never
			convertPath: never
			ignore: true
		}
	>,
	{
		logger,
		errorPage = "404.html",
		session,
		modifyRequest,
		proxiedProperties = [
			"method",
			"headers",
			"body",
			"destination",
			"referrer",
			"referrerPolicy",
			"mode",
			"credentials",
			"cache",
			"redirect",
			"integrity",
			"keepalive"
		] as (keyof Request)[]
	}: {
		/**
		 * Optional logger. It's suggested you not pass this unless you're traceging in dev mode as a lot of requests can be made.
		 */
		logger?: {
			trace: (...args: any[]) => void
			error: (...args: any[]) => void
		}

		/**
		 * The path to the error page. Defaults to "/404.html".
		 *
		 * The module forces nuxt to generate it as it's not rendered in build mode. This is only used for 404 errors. The 400 error for bad requests still just returns Bad Request for now. This might become more flexible in the future.
		 */
		errorPage?: string

		/**
		 * The window session the requests should be made from, i.e. the same session whose `protocol` you passed first.
		 *
		 * `net.fetch` always uses the default session, so without this, cookies, cache and proxy settings of a partitioned window session are bypassed, and requests for a partitioned window go out with an empty cookie jar.
		 */
		session?: Session
		/** Request properties forwarded to the proxied request. The url is always replaced. */
		proxiedProperties?: (keyof Request)[]
		modifyRequest?: (init: RequestInit, url: string) => RequestInit

	} = {}
): void {
	const routeProxyKeys = keys(routeProxies)
	if (protocol.isProtocolHandled(protocolName)) {
		throw new Error(`Protocol ${protocolName} is already handled.`)
	}
	// net.fetch is hardcoded to the default session, a partitioned window needs its own
	const netFetch: typeof net.fetch = session
		? async (input, init) => session.fetch(input as Parameters<Session["fetch"]>[0], init)
		: net.fetch.bind(net)

	let errorPage404: string | undefined
	// note that while it would be nice to do protocol.isProtocolRegistered
	// to check the user correctly registered it
	// it's deprecated for some reason and also it doesn't work (so maybe because of that)!
	protocol.handle(protocolName, async request => {
		errorPage404 ??= await getFromCacheOr(cache, "404.html", async key => getPathToServe(path.join(basePath, errorPage), "404.html", key, logger), logger)

		if (!errorPage404) {
			throw new Error(`Error page ${path.join(basePath, errorPage)} does not exist. Did you override the routeRules for it?`)
		}

		const parsedUrl = new URL(request.url)
		// we can ignore the host, as getPaths sets it to bundle (e.g. protocol://bundle/path/to/file)
		const requestPath = decodeURIComponent(parsedUrl.pathname)


		// this must be on a seperate cache because the result and key are different since fetching is different
		const cachedProxyResult = await getFromCacheOr(proxyCache, requestPath, _ /* requestPath */ => {
			const matchedProxyKeys = routeProxyKeys.filter(key => requestPath.startsWith(key))
			const proxyKey = matchedProxyKeys.sort((a, b) => b.length - a.length)[0]

			const proxyEntry = proxyKey && routeProxies[proxyKey]
			if (proxyKey && proxyEntry && !(typeof proxyEntry === "object" && proxyEntry?.ignore)) {
				const proxyUrl = typeof proxyEntry === "string" ? proxyEntry : proxyEntry?.url

				const finalPath = typeof proxyEntry === "object" && proxyEntry?.convertPath
					? proxyEntry.convertPath(proxyKey, proxyUrl, requestPath, parsedUrl.search)
					: proxyUrl + requestPath

				if (logger) {
					logger.trace({
						ns: "main:createProxiedProtocolHandler:fetchingViaProxy",
						requestUrl: request.url,
						proxyKey,
						route: proxyUrl,
						requestPath,
						finalPath
					})
				}
				return finalPath
			}
			return undefined
		})
		if (cachedProxyResult) {
			if (logger) {
				logger.trace({
					ns: "main:createProxiedProtocolHandler:fetchingViaProxy(cached)",
					requestUrl: request.url,
					requestPath,
					finalPath: cachedProxyResult
				})
			}
			let init = pick(request, proxiedProperties) as RequestInit
			// fetch rejects a streamed body unless the stream mode is declared
			if (init.body) (init as any).duplex = "half"
			const finalUrl = cachedProxyResult + parsedUrl.search
			const headers = new Headers(init.headers)
			headers.set("origin", new URL(finalUrl).origin)
			headers.set("referer", finalUrl)
			headers.set("sec-fetch-site", "same-origin")
			init.headers = headers
			if (modifyRequest) init = modifyRequest(init, finalUrl)
			return netFetch(finalUrl, init)
		}

		const originalPath = path.join(basePath, requestPath)
		const pathWithIndexHtml = path.join(originalPath, "index.html")

		// the safety checks are modified from this example
		// https://www.electronjs.org/docs/latest/api/protocol#protocolhandlescheme-handler
		const relativePath = path.relative(basePath, originalPath)
		const isSafe = !relativePath.startsWith("..") && !path.isAbsolute(relativePath)

		if (!isSafe) {
			if (logger) {
				logger.error({
					ns: "main:createProxiedProtocolHandler:badRequest",

					request: pick(request, [
						"url", "headers", "destination", "referrer", "referrerPolicy", "mode", "credentials", "cache", "redirect", "integrity", "keepalive",
						// these also seem to exist
						...(["isReloadNavigation", "isHistoryNavigation"] as any)
					]),
					requestPath,
					pathWithIndexHtml,
					relativePath,
					originalPath,
					isSafe
				})
			}

			return new Response(JSON.stringify({
				error: "Bad Request - Unsafe Path"
			}), {
				headers: { "content-type": "application/json" },
				status: 400
			})
		}


		const pathToServe = await getFromCacheOr(cache, request.url, async key => getPathToServe(originalPath, pathWithIndexHtml, key, logger), logger)

		if (!pathToServe) {
			if (logger) {
				logger.error({
					ns: "main:createProxiedProtocolHandler:noFileFound",
					requestUrl: request.url,
					originalPath,
					requestPath,
					pathWithIndexHtml,
					pathToServe,
					errorPath: pathToFileURL(errorPage404).toString()
				})
			}
			const res = await netFetch(pathToFileURL(errorPage404).toString(), {
				// see below
				bypassCustomProtocolHandlers: true
			})
				.catch(err => err)
			return res
		}

		const finalPath = pathToFileURL(pathToServe).toString()
		if (logger) {
			logger.trace({
				ns: "main:createProxiedProtocolHandler:fetchingFile",
				requestUrl: request.url,
				finalPath,
				requestPath,
				originalPath
			})
		}

		const response = await netFetch(finalPath, {
			// avoid infinite loop if protocolName protocol is "file"
			// or file is otherwise handled
			bypassCustomProtocolHandlers: true
		}).catch(err => {
			if (logger) {
				logger.error({
					ns: "main:createProxiedProtocolHandler:fetchError",
					requestUrl: request.url,
					finalPath,
					requestPath,
					originalPath,
					err
				})
			}
			return err
		})

		return response
	})
}
