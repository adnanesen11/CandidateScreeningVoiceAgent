# Candidate Screening Voice Agent

AI-powered voice agent for conducting candidate screening interviews using Amazon Nova Sonic.

## Quick Setup

### 1. Prerequisites
- Node.js (v14 or higher)
- AWS Account with Bedrock access
- AWS CLI installed

### 2. AWS Configuration
Run AWS configure to set up your credentials:
```bash
aws configure --profile bedrock-test
```

Enter your:
- AWS Access Key ID
- AWS Secret Access Key
- Default region: `us-east-1`
- Default output format: `json`

### 3. Install Dependencies
Navigate to the websocket-nodejs folder:
```bash
cd speech-to-speech/sample-codes/websocket-nodejs
npm install
```

### 4. Environment Setup (Optional)
Create a `.env` file in the websocket-nodejs folder if you need custom configuration:
```env
AWS_PROFILE=bedrock-test
AWS_REGION=us-east-1
PORT=3000
```

### 5. Build and Run
```bash
npm run build
npm start
```

Then open your browser to `http://localhost:3000`

## Project Structure

This repo contains Amazon Nova samples, but you only need:
```
speech-to-speech/sample-codes/websocket-nodejs/
```

All other folders are reference examples and not required for the candidate screening agent.

## Usage

### Web Interface
1. Start the server: `npm start`
2. Open browser to `http://localhost:3000`
3. Grant microphone permissions
4. Start the interview

### CLI Mode (Testing)
Process pre-recorded audio:
```bash
npm run cli
```

Outputs will be saved to `./output/` directory.

## IAM Permissions

Your AWS identity needs Bedrock access. Attach this policy:
```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Action": ["bedrock:*"],
            "Resource": "*"
        }
    ]
}
```

## Troubleshooting

- **Connection issues**: Verify AWS credentials with `aws sts get-caller-identity --profile bedrock-test`
- **Microphone not working**: Check browser permissions
- **Build errors**: Delete `node_modules` and run `npm install` again
