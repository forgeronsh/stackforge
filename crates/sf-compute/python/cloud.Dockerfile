# The `python` box of compute() on Forgeron Cloud: that of `Dockerfile`, with the small server that
# takes the files of a job and starts its script. One container, a machine of its own, does one job.
FROM python:3.14.11-slim@sha256:6d1ef73b35eb9aa9e2e268517bc82e2e8ec7a74dbac397b46c70b020331084d0
COPY requirements.txt /box/requirements.txt
RUN pip install --no-cache-dir --no-compile --only-binary :all: --require-hashes -r /box/requirements.txt
RUN python -m compileall -q /usr/local/lib/python3.14/site-packages || true
RUN python -c "import numpy, openpyxl, pandas"
COPY cloud.py /box/cloud.py
RUN useradd --uid 10001 --home-dir /tmp --no-create-home box && install -d -o box -g box /work
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp OPENBLAS_NUM_THREADS=1
USER box
WORKDIR /work
EXPOSE 8080
ENTRYPOINT ["python", "/box/cloud.py"]
