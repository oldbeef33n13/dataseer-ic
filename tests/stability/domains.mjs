import {cloudPublication} from '../../scripts/cloudops.mjs';
import {synthetic,end} from '../../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {synthetic as pods} from '../../vendors/lab-ontology/kubernetes_model/sample.mjs';
import manifest from '../../vendors/lab-ontology/kubernetes_model/manifest.json' with {type:'json'};
import intent from '../../vendors/lab-ontology/kubernetes_model/intent.json' with {type:'json'};
import {definitionPublication} from '../../vendors/dari/packages/dari-model/src/definition-package.ts';
export function register(registry,extension){
  registry.register(cloudPublication(synthetic(),end,undefined,extension));
  registry.register(definitionPublication({domain:{...manifest,...intent},tenant:'demo',data:pods(),
    permissions:manifest.permissions,bindings:{since:end-604800,until:end,cpu:.8}}));
  return registry.connect('demo',['cloudops','kubernetes']);
}
