// One stack per environment: a Lambda and the Secrets Manager secret it reads at runtime.
import { App, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

// Config is not secret, so it is plain code: a reviewer sees the value, and nobody needs a key.
const config = {
  dev: {
    PUBLIC_API_URL: 'https://api.dev.example.com',
    DB_HOST: 'db.dev.internal.example.com',
    DB_NAME: 'shop_dev',
    DB_USER: 'app_dev',
  },
  prod: {
    PUBLIC_API_URL: 'https://api.example.com',
    DB_HOST: 'db.internal.example.com',
    DB_NAME: 'shop',
    DB_USER: 'app',
  },
};

const app = new App();
for (const [env, values] of Object.entries(config)) {
  const stack = new Stack(app, `SopsDemo-${env}`, { env: { region: 'eu-central-1' } });

  // Secrets never pass through this file. The stack only creates an empty container;
  // `make deploy` fills it from secrets.<env>.yaml.
  const secret = new secretsmanager.Secret(stack, 'RuntimeSecret', {
    secretName: `sops-demo/${env}/runtime`,
    removalPolicy: RemovalPolicy.DESTROY,
  });

  const fn = new lambda.Function(stack, 'Fn', {
    functionName: `sops-demo-${env}`,
    runtime: lambda.Runtime.NODEJS_22_X,
    handler: 'handler.handler',
    code: lambda.Code.fromAsset('src'),
    environment: {
      ...values,
      CONFIG_KEYS: Object.keys(values).join(','),
      SECRET_ID: secret.secretName,
    },
  });
  secret.grantRead(fn);
}
