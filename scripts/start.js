import {createAppServer} from './server.js';

const hosted = Boolean(process.env.PORT);
const port = Number(process.env.PORT || 8000);
const server = createAppServer({localOnly:!hosted});
server.on('error',error => {
  console.error('Could not start Card Compass: ' + error.message);
  process.exitCode = 1;
});
server.listen(port,hosted?'0.0.0.0':'127.0.0.1',()=>console.log(
  hosted ? 'Card Compass listening on port ' + port : 'Card Compass is running at http://127.0.0.1:' + port
));
