#!/bin/sh
# What an upgrade costs: the same code against older versions of its library, type-checked, built and run. Works in .tools/.
cd "$(dirname "$0")"; here=$PWD
for v in 31.0.0 35.0.0 38.0.0 38.1.3 40.0.0; do
  d=$here/.tools/old/$v/editor; rm -rf "$d"; mkdir -p "$d/workbench"
  cp -R src "$d/"; cp tsconfig.json "$d/"; ln -s "$here/node_modules" "$d/node_modules"
  sed 's|"extends": "../../ui|"extends": "../../../../../../ui|' tsconfig.json > "$d/tsconfig.json"
  cp -R workbench/*.ts workbench/index.html workbench/third workbench/parts "$d/workbench/"
  sed 's|"extends": "../../../ui|"extends": "../../../../../../../ui|' workbench/tsconfig.json > "$d/workbench/tsconfig.json"
  sed "s/41\.0\.0/$v/g" workbench/package.json > "$d/workbench/package.json"
  cd "$d/workbench"
  npm i --no-audit --no-fund > npm.log 2>&1 || { echo "$v: install failed: $(grep -m2 'npm error' npm.log | tr '\n' ' ')"; cd "$here"; continue; }
  echo "$v (VS Code $(sed -n "s/.*version: '\(1[^']*\)'.*/\1/p" node_modules/@codingame/monaco-vscode-api/vscode/src/vs/platform/product/common/product.js | head -1)): type errors $("$here/node_modules/.bin/tsc" -p . | grep -c 'error TS')"
  "$here/node_modules/.bin/tsc" -p . | grep 'error TS' | cut -c1-170 | head -6
  for p in workbench third parts; do c=vite.config.ts; [ $p = workbench ] || c=$p/vite.config.ts; npx vite build --config $c --outDir "$here/dist/old-$v-$p" --base "/old-$v-$p/" > build.log 2>&1 && echo "  $p builds" || echo "  $p does not build: $(grep -m1 -A3 -i 'error' build.log | tr '\n' ' ' | cut -c1-240)"; done
  cd "$here"
done
