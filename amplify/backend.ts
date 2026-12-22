import { defineBackend } from '@aws-amplify/backend';
import { CfnFunction } from 'aws-cdk-lib/aws-lambda';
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

// Let DynamoDB delete records whose expiresAt (Unix seconds) has passed, so
// abandoned games and users who stopped coming do not pile up. DynamoDB
// deletes expired items within about two days, not at the exact time.
for (const model of ['User', 'Room', 'Senryu', 'Character']) {
  backend.data.resources.cfnResources.amplifyDynamoDbTables[model].timeToLiveAttribute = {
    attributeName: 'expiresAt',
    enabled: true,
  };
}

// @aws-amplify/backend (as of 1.25.1) hard-codes Node.js 22 for the branch
// linker Lambda, and Lambda ends Node.js 22 support on 2027-05-30. Override
// the runtime until the library moves on. The construct only exists in branch
// deployments (not in sandbox), hence the optional chaining.
const branchLinkerFn = backend.stack.node
  .tryFindChild('AmplifyBranchLinker')
  ?.node.tryFindChild('CustomResourceLambda')
  ?.node.defaultChild as CfnFunction | undefined;
if (branchLinkerFn) {
  branchLinkerFn.runtime = 'nodejs24.x';
}
