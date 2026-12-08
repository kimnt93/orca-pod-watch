// Both entry points run in a process of their own, so a smaller young generation is theirs to
// choose: the garbage of each refresh then stays about 80 MB lower than with V8's defaults.
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--optimize-for-size');
setFlagsFromString('--max-semi-space-size=2');
