# The `python` box of compute(): what a script of an app finds, and nothing of the app. Each server
# builds it once, from the files of this folder, when it first needs it (crates/sf-compute).
FROM python:3.14.11-slim@sha256:6d1ef73b35eb9aa9e2e268517bc82e2e8ec7a74dbac397b46c70b020331084d0
COPY requirements.txt /box/requirements.txt
RUN pip install --no-cache-dir --no-compile --only-binary :all: --require-hashes -r /box/requirements.txt
# A package may ship a file made not to compile: this only makes the start faster.
RUN python -m compileall -q /usr/local/lib/python3.14/site-packages || true
RUN python -c "import numpy, openpyxl, pandas, scipy"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp OPENBLAS_NUM_THREADS=1
WORKDIR /work
