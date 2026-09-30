#!/bin/bash
# run_training.sh
# Automated script to start training either TS-CAN or PhysNet
# using the rPPG-Toolbox setup in Rppg-Model-Updated

echo "============================================="
echo "    rPPG Pipeline - Deep Model Training      "
echo "============================================="

# Ensure working directory is the rPPG-Toolbox root
cd "$(dirname "$0")/Rppg-Model-Updated" || exit 1

if [ -z "$1" ]; then
    echo "Usage: ./run_training.sh {tscan|physnet} [/path/to/dataset]"
    echo "Example: ./run_training.sh tscan /datasets/MMPD"
    exit 1
fi

MODEL=$1
DATA_PATH=$2

if [ "$MODEL" == "tscan" ]; then
    CONFIG="configs/train_configs/Custom_Training_TSCAN.yaml"
    echo "Using TS-CAN configuration: $CONFIG"
elif [ "$MODEL" == "physnet" ]; then
    CONFIG="configs/train_configs/Custom_Training_PHYSNET.yaml"
    echo "Using PhysNet configuration: $CONFIG"
else
    echo "Invalid model: $MODEL (choose 'tscan' or 'physnet')"
    exit 1
fi

# Activate the uv or conda environment if present
if [ -d ".venv" ]; then
    echo "Activating uv virtual environment..."
    source .venv/bin/activate
elif command -v conda &> /dev/null; then
    echo "Activating conda environment 'rppg-toolbox'..."
    source "$(conda info --base)/etc/profile.d/conda.sh"
    conda activate rppg-toolbox
fi

# Temporarily override DATA_PATH in config if passed as arg
if [ ! -z "$DATA_PATH" ]; then
    # Modify yaml using a simple python script
    python -c "
import yaml
with open('$CONFIG', 'r') as f:
    cfg = yaml.safe_load(f)
cfg['TRAIN']['DATA']['DATA_PATH'] = '$DATA_PATH'
cfg['VALID']['DATA']['DATA_PATH'] = '$DATA_PATH'
with open('$CONFIG', 'w') as f:
    yaml.dump(cfg, f)
"
    echo "Updated DATA_PATH in config to: $DATA_PATH"
fi

echo "Starting training..."
python main.py --config_file "$CONFIG"
