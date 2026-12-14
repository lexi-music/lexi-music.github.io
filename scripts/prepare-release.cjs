const fs=require('fs'),crypto=require('crypto'),{execFileSync}=require('child_process');
const project=require('./check-project.cjs');
const paths=execFileSync('git',['ls-files','-z','--','dist'],{encoding:'utf8'}).split('\0').filter(Boolean)
  .map(p=>p.slice(5)).filter(p=>p!=='.nojekyll'&&p!=='release.json');
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(process.env.GITHUB_SHA&&process.env.GITHUB_SHA!==sha)throw Error('Workflow SHA does not match source');
const files=Object.fromEntries(paths.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync('dist/'+p)).digest('hex')]));
fs.writeFileSync('dist/release.json',JSON.stringify({...project,appVersion:JSON.parse(fs.readFileSync('version.json')).version,commit:sha,files},null,2)+'\n');
console.log('Release prepared for '+project.productionOrigin+' at '+sha);
