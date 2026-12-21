import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';
import { data } from './data/resource';

const backend = defineBackend({
  auth,
  data,
});

// The original API key (logical ID ...DefaultApiKey1C8ED374) expired and was
// removed by AppSync, so CloudFormation can no longer update it. A new logical
// ID makes CloudFormation create a fresh key instead.
backend.data.resources.cfnResources.cfnApiKey?.overrideLogicalId('DefaultApiKey20261221');
