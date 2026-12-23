import { AppConstants } from "../../src/utils/constants";

export enum Platforms {
    "linux-x64" = "bun-linux-x64-modern",
    "linux-x64-baseline" = "bun-linux-x64-baseline",
    "linux-arm64" = "bun-linux-arm64"
}

export type PlatformArg = keyof typeof Platforms | "auto";

class CompilerCommand {

	public sourcemap = true;
	public minify = true;
	public bytecode = true;
	public entrypoint = "./scripts/entrypoint.ts";
	public outfile = `./build/bin/${AppConstants.BINARY_NAME}`;
	public platform: PlatformArg = "auto";
	public env: NodeJS.ProcessEnv = {};
	private additionalArgs: string[] = [];

    constructor(private baseCommand = "bun build --compile") {}

    public addArg(arg: string) {
        this.additionalArgs.push(arg);
    }

    public getCommand() {
        return [
            this.baseCommand,
            (this.sourcemap ? "--sourcemap" : ""),
            (this.minify ? "--minify" : ""),
            (this.bytecode ? "--bytecode --format=esm" : ""),
            this.entrypoint,
            "--outfile", this.outfile,
            (this.platform === "auto" ? "" : `--target=${Platforms[this.platform]}`),
            ...Object.entries(this.env).map(([key, value]) => `--define "process.env.${key}='${value}'"`),
            ...this.additionalArgs
        ].join(" ");
    }

}

export class Compiler {

    private command = new CompilerCommand();

    constructor(
        private platform: PlatformArg,
        private version: string,
        versionInFileName: boolean
    ) {
        if (versionInFileName) {
            this.command.outfile += `-v${this.version}`;
        }

        this.command.platform = platform;

        if (platform !== "auto") {
            if (!Object.keys(Platforms).some((p) => p === platform)) {
                throw new Error(`Invalid platform: ${platform}`);
            }
            this.command.outfile += `-${platform}`;
        }
        
        this.command.env.APP_VERSION = this.version;

        this.command.addArg("--asset ./drizzle/migrations");
        // hono-openapi's JSON-schema helper imports this optional zod 3 converter on demand. Zod 4
        // doesn't need it and it isn't installed, so leave it out instead of failing to resolve it.
        this.command.addArg("--external zod-to-json-schema");
	}

    /** Runs the build. Returns `false` after logging the error, so the CLI exits with code 1. */
    async build() {
        try {
            console.log(`Building from sources. Version: ${this.version} Platform: ${this.platform}`);

            const output = await Bun.$`${{ raw: this.command.getCommand() }}`.text();

            console.log(output);
            return true;
        } catch (err: any) {
            console.log(`Compiling Failed:\n`, err);
            return false;
        }
    }

}