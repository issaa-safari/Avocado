const fs=require('fs'),vm=require('vm');
const test=fs.readFileSync('tests/normalize-check.txt','utf8');
vm.runInThisContext(fs.readFileSync('public/live-data.js','utf8')+'\n'+test);
