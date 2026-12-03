import { build,context } from 'esbuild';
import { readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {createAppServer} from './server.js';
import {spawnSync} from 'node:child_process';
if(process.argv.includes('--test')){
  const dir=mkdtempSync(path.join(tmpdir(),'reward-route-tests-'));
  try {
    const entries=['engine','import-wallet'].map(n=>'src/test/'+n+'.test.ts');
    await build({loader:{".md":"text"},entryPoints:entries,outdir:dir,bundle:true,platform:'node',format:'esm',outExtension:{'.js':'.mjs'},alias:{'@':path.resolve('src')}});
    process.exitCode=spawnSync(process.execPath,['--test',...entries.map(f=>path.join(dir,path.basename(f,'.ts')+'.mjs'))],{stdio:'inherit'}).status??1;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}else{
  mkdirSync('docs',{recursive:true});
  const html=readFileSync('index.html','utf8').replace('</head>','<link rel="stylesheet" href="./app.css"></head>').replace('./src/main.js','./app.js');
  writeFileSync('docs/index.html',html);writeFileSync('docs/.nojekyll','');
  const options={loader:{'.md':'text'},entryPoints:['src/main.js'],outfile:'docs/app.js',bundle:true,minify:true,format:'esm',target:'es2020'};
  if(process.argv.includes('--serve')){const c=await context(options);await c.watch();await c.rebuild();const server=createAppServer();server.listen(8000,'127.0.0.1',()=>console.log('http://127.0.0.1:8000'))}else {
    await build(options);
    // Inline the small static site so the exact release also runs from disk.
    const css=readFileSync('docs/app.css','utf8'), js=readFileSync('docs/app.js','utf8');
    writeFileSync('docs/index.html',html.replace('<link rel="stylesheet" href="./app.css">',()=>'<style>'+css+'</style>').replace('<script type="module" src="./app.js"></script>',()=>'<script type="module">'+js.replace(/<\/script/gi,'<\\/script')+'</script>'));
    // Keep the built assets available for hosted clients using their existing URLs.
  }
}
