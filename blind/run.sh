# Starts the pilot named by the first argument: a pilot.py under Python, anything else under Node.js.
case "$1" in
  *.py) exec python3 -I -c 'import sys; sys.path.insert(0, "/opt/blind/python"); from frontierfly._host import main; sys.exit(main())' "$1" ;;
  *) exec node /opt/blind/host.mjs "$1" ;;
esac
