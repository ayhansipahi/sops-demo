# How a secret travels: git (encrypted) -> Secrets Manager -> the running app.
# ENV picks the secrets file and the stack: `make deploy ENV=prod`
ENV ?= dev
export AWS_REGION := eu-central-1
.PHONY: deploy invoke destroy

# cdk deploys the code and the plain config. It never sees a secret.
# Then the one decryption: secrets.<env>.yaml goes to Secrets Manager, where the app reads it while running.
deploy:
	npx cdk deploy SopsDemo-$(ENV) --require-approval never
	sops -d --output-type json secrets.$(ENV).yaml | \
		aws secretsmanager put-secret-value --secret-id sops-demo/$(ENV)/runtime --secret-string file:///dev/stdin

invoke:
	@aws lambda invoke --function-name sops-demo-$(ENV) /tmp/sops-demo.json > /dev/null && jq . /tmp/sops-demo.json

destroy:
	npx cdk destroy SopsDemo-$(ENV) --force
