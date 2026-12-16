#!/usr/bin/env bash
set -euo pipefail
umask 077
port=$1
[[ "$port" =~ ^[1-9][0-9]{3,4}$ ]] && ((port<=65535)) || exit 2
root=$PWD
: "${IC_LIVE_DSH:?}" "${DSH_MODULES:?}" "${IC_TRIAL_ROOT:?}"
mkdir -p "$IC_TRIAL_ROOT/$port"
export DSH_HOME="$IC_TRIAL_ROOT/$port/dsh"
mkdir "$DSH_HOME"
export IC_WEB_TRIAL="$(realpath "$DSH_HOME")"
mkdir "$DSH_HOME/packages"
cp -a "$IC_LIVE_DSH/profiles" "$DSH_HOME/"
ln -s "$IC_LIVE_DSH/runtime" "$DSH_HOME/runtime"
cp -a vendors/dari/dist/dsh-plugin-dari{,-client} vendors/dari/packages/dsh/dsh-preset-dari "$DSH_HOME/packages/"
cd "$DSH_HOME"
export DEEPSEEK_API_KEY=isolated-local-placeholder
sed -i "s|$IC_LIVE_DSH/|$DSH_HOME/|g" profiles/web/package.json
"$DSH_HOME/runtime/node_modules/.bin/dsh" --profile web --patch "$root/tests/web-delivery/trial.patch.yml" --port "$port" --host 127.0.0.1 --no-open |node "$root/scripts/capture-token.mjs" "$DSH_HOME/trial-token"
