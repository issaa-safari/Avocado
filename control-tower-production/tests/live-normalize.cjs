/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS browser test runner */
const fs=require('fs'),vm=require('vm');
const ctx=vm.createContext({console,Date,Intl,URL,URLSearchParams,Map,Set});
vm.runInContext(fs.readFileSync('public/live-data.js','utf8'),ctx);
let engine=fs.readFileSync('engine.mjs','utf8');engine=engine.slice(engine.indexOf('function geoDistance')).replace('export function liveNormalize','function liveNormalize');
vm.runInContext(engine,ctx);
vm.runInContext(fs.readFileSync('tests/normalize-check.txt','utf8'),ctx);
