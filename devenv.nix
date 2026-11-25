{ inputs, pkgs, lib, config, ... }:

{
  imports = [ inputs.utils.devenvModule ];

  overlays = [
    (final: prev: {
      playwright-test = inputs.playwright.packages.${prev.system}.playwright-test;
      playwright-driver = inputs.playwright.packages.${prev.system}.playwright-driver;
    })
  ];

  # keep pnpm `packageManager` field in sync with the provided devenv pnpm version (you can get it by running devenv shell -- pnpm --version)
  custom.js.nodejs.package = pkgs.nodejs_24;
  env.PNPM_CONFIG_PM_ON_FAIL = "ignore";
  custom.js.pnpm.package = inputs.nixpkgs-unstable.legacyPackages.${pkgs.system}.pnpm;
  custom.js.setupPlaywright = true;
  custom.js.playwrightDriverPackage = pkgs.playwright-driver;
  custom.electron.enabled = true;
  custom.electron.package = pkgs.electron_44-bin;

  # user has this set globally sometimes, it must NOT be set for things to function correctly inside devenv
  env.ELECTRON_RUN_AS_NODE = "";

  processes.nuxt = {
    ports.http.allocate = 3000;
    exec = ''NUXT_PORT=${toString config.processes.nuxt.ports.http.value} pnpm test:server --port ${toString config.processes.nuxt.ports.http.value}'';
  };

  scripts = {
    debugNixBuild = {
      exec = ''
        nix develop .#packages.${pkgs.system}.default --ignore-environment
      '';
      description = ''
        Debug the nix build. Once in the shell run: genericBuild or run each phase individually: [unpackPhase configurePhase eval "\$buildPhase" installPhase]
      '';
    };
    getPortNuxt = {
      exec = ''
        exec_output=$(devenv processes list "$@" 2>/dev/null | grep nuxt | tail -c 5)

        echo "$exec_output"
        if [ -z "$exec_output" ]; then
            echo "Error: Output is blank" >&2
            exit 1
        fi
      '';
    };
  };
}
